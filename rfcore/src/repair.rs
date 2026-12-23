//! Repair an existing passive DAS with the fewest engineering changes.
//!
//! Unlike Fix EIRP (`eirp.rs`, left as it is), a repair may also change the
//! network's shape: move a branch to another output, take out a part that only
//! costs loss (a combiner with one input, a splitter with one output used),
//! upsize a splitter and feed a branch from its new output. The planner
//! describes each change as edits of the rf-signal-flow contract, plus the
//! items it takes out.
//!
//! Every candidate design is evaluated with the signal-flow engine for every
//! band. Designs are ranked by, in order:
//! 1. antenna/band rows outside the EIRP window (hard requirement),
//! 2. total dB outside the window,
//! 3. EIRP spread beyond the balance window (when one is given),
//! 4. number of changes,
//! 5. cost of the changes.
//!
//! Refused: an antenna losing its feed, an antenna outside the scope changing,
//! a part loaded above its power rating beyond what it already carried.
//!
//! Request (`op: "dasRepair"`):
//! ```text
//! { network, carrierIds, antennas: [{ id, inScope, sectorId }],
//!   limits: { <carrierId>: { min, max } }, balanceDb?: number,
//!   candidates: [{ key, text, cost, uses: [..], edit: { components, cables },
//!                  remove: { components: [ids], cables: [ids] } }],
//!   maxChanges: 8, beamWidth: 8 }
//! ```
//! Two candidates that share a `uses` entry (the same part, cable or port)
//! are never combined.
//! Result: `{ engine, status: "blocked" | "in-range" | "done", problems, before, after,
//! changes: [index], unmet: [{ key, low, gapDb }], spreadDb: [per band], evaluated }`.

use crate::contract::{apply_edits, Contract, Edit};
use crate::feeds::feeds_of;
use crate::flow::evaluate;
use crate::js::{dbm_to_watts, finite, jnum, text, truthy};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const EPS: f64 = 1e-6;

fn round(v: f64, d: i32) -> f64 {
    let k = libm::pow(10.0, f64::from(d));
    libm::floor(v * k + 0.5) / k
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Array(a)) => a,
        _ => &[],
    }
}

#[derive(Clone)]
struct Row {
    key: String,
    antenna: usize,
    carrier: usize,
    port_dbm: f64,
    gain: Option<f64>,
    eirp: Option<f64>,
}

struct Candidate {
    cost: f64,
    uses: Vec<String>,
    edit: Edit,
    remove_components: Vec<String>,
    remove_cables: Vec<String>,
}

struct Problem {
    carriers: Vec<String>,
    limits: Vec<(f64, f64)>,
    ids: Vec<String>,
    in_scope: Vec<bool>,
    default_sector: HashMap<String, Value>,
    ratings: HashMap<String, f64>,
    balance: Option<f64>,
}

struct Eval {
    rows: Vec<Row>,
    input_w: HashMap<String, f64>,
}

impl Problem {
    fn off(&self, r: &Row) -> f64 {
        let (min, max) = self.limits[r.carrier];
        r.eirp.map_or(0.0, |e| (min - e).max(e - max).max(0.0))
    }

    fn evaluate(&self, net: &Contract) -> Result<Eval, String> {
        let mut rows = Vec::new();
        let mut input_w: HashMap<String, f64> = HashMap::new();
        for (ci, carrier) in self.carriers.iter().enumerate() {
            let flow = evaluate(net, Some(std::slice::from_ref(carrier)));
            let feeds = feeds_of(net, &flow, &self.default_sector)?;
            for (id, r) in &flow.components {
                if let Some(dbm) = r.composite_in {
                    *input_w.entry(id.clone()).or_insert(0.0) += dbm_to_watts(dbm);
                }
            }
            for (ai, id) in self.ids.iter().enumerate() {
                let Some(feed) = feeds.get(id) else { continue };
                rows.push(Row {
                    key: format!("{id}|{carrier}"),
                    antenna: ai,
                    carrier: ci,
                    port_dbm: feed.power_dbm,
                    gain: feed.gain_dbi,
                    eirp: feed.gain_dbi.map(|g| feed.power_dbm + g),
                });
            }
        }
        Ok(Eval { rows, input_w })
    }

    /// Per band: strongest minus weakest EIRP of the antennas in scope.
    fn spread(&self, rows: &[Row]) -> Vec<f64> {
        (0..self.carriers.len())
            .map(|c| {
                let e: Vec<f64> = rows.iter().filter(|r| r.carrier == c && self.in_scope[r.antenna]).filter_map(|r| r.eirp).collect();
                if e.is_empty() {
                    0.0
                } else {
                    e.iter().cloned().fold(f64::MIN, f64::max) - e.iter().cloned().fold(f64::MAX, f64::min)
                }
            })
            .collect()
    }
}

#[derive(Clone)]
struct State {
    changes: Vec<usize>,
    rows: Vec<Row>,
    /// [rows out, dB out, spread beyond the balance window]
    score: [f64; 3],
}

/// The shortfall counted for an antenna with no signal, per band (dB).
const UNFED_DB: f64 = 100.0;

fn rank(s: &State, cands: &[Candidate]) -> [f64; 5] {
    [s.score[0], s.score[1], s.score[2], s.changes.len() as f64, s.changes.iter().map(|&i| cands[i].cost).sum()]
}

fn better(a: &[f64], b: &[f64]) -> bool {
    for i in 0..a.len() {
        if (a[i] - b[i]).abs() > EPS {
            return a[i] < b[i];
        }
    }
    false
}

fn ids(v: Option<&Value>, key: &str) -> Vec<String> {
    v.map(|v| list(v, key).iter().map(|x| text(Some(x))).collect()).unwrap_or_default()
}

/// The network with the changes applied: edits, then the items taken out.
fn build(net: &Contract, cands: &[Candidate], changes: &[usize]) -> Option<Contract> {
    let edits: Vec<&Edit> = changes.iter().map(|&i| &cands[i].edit).collect();
    let mut out = apply_edits(net, &edits)?;
    let rc: HashSet<&str> = changes.iter().flat_map(|&i| cands[i].remove_components.iter().map(String::as_str)).collect();
    let rk: HashSet<&str> = changes.iter().flat_map(|&i| cands[i].remove_cables.iter().map(String::as_str)).collect();
    out.components.retain(|c| !rc.contains(c.id.as_str()));
    out.cables.retain(|c| !rk.contains(c.id.as_str()));
    Some(out)
}

pub fn repair(req: &Value, progress: &mut dyn FnMut(usize)) -> Result<Value, String> {
    let net = Contract::parse(req.get("network").ok_or("dasRepair: network is required")?);
    let carriers: Vec<String> = list(req, "carrierIds").iter().map(|c| text(Some(c))).collect();
    if carriers.is_empty() {
        return Err("dasRepair: carrierIds is empty".into());
    }
    let mut limits = Vec::new();
    for c in &carriers {
        let l = req.get("limits").and_then(|l| l.get(c));
        match (finite(l.and_then(|l| l.get("min"))), finite(l.and_then(|l| l.get("max")))) {
            (Some(a), Some(b)) if a <= b => limits.push((a, b)),
            _ => return Err(format!("dasRepair: carrier {c} needs a minimum EIRP at or below the maximum")),
        }
    }
    let ants = list(req, "antennas");
    let mut cands = Vec::new();
    for c in list(req, "candidates") {
        let key = text(c.get("key"));
        let mut uses: Vec<String> = list(c, "uses").iter().map(|u| text(Some(u))).collect();
        uses.push(key.clone());
        cands.push(Candidate {
            cost: finite(c.get("cost")).unwrap_or(0.0),
            uses,
            edit: Edit::parse(c.get("edit").unwrap_or(&Value::Null))?,
            remove_components: ids(c.get("remove"), "components"),
            remove_cables: ids(c.get("remove"), "cables"),
        });
    }
    let max_changes = finite(req.get("maxChanges")).unwrap_or(8.0).max(0.0) as usize;
    let beam_width = finite(req.get("beamWidth")).unwrap_or(8.0).max(1.0) as usize;
    let p = Problem {
        carriers,
        limits,
        ids: ants.iter().map(|a| text(a.get("id"))).collect(),
        in_scope: ants.iter().map(|a| truthy(a.get("inScope"))).collect(),
        default_sector: ants.iter().map(|a| (text(a.get("id")), a.get("sectorId").cloned().unwrap_or(Value::Null))).collect(),
        ratings: net.components.iter().filter(|c| c.ctype != "antenna" && c.ctype != "bts").filter_map(|c| c.max_power_w.map(|w| (c.id.clone(), w))).collect(),
        balance: finite(req.get("balanceDb")).filter(|b| *b >= 0.0),
    };
    let row_json = |r: &Row| json!({ "key": r.key, "antennaId": p.ids[r.antenna], "carrierId": p.carriers[r.carrier],
                                     "portDbm": r.port_dbm, "gainDbi": jnum(r.gain), "eirpDbm": jnum(r.eirp) });

    let base = match p.evaluate(&net) {
        Ok(b) => b,
        Err(problem) => return Ok(json!({ "engine": crate::engine(), "status": "blocked", "problems": [problem], "evaluated": 0 })),
    };
    let base_keys: Vec<(String, usize, Option<f64>)> = base.rows.iter().map(|r| (r.key.clone(), r.antenna, r.eirp)).collect();
    let fed: HashSet<usize> = base.rows.iter().map(|r| r.antenna).collect();

    // None when refused
    let score_of = |e: &Eval| -> Option<[f64; 3]> {
        let by_key: HashMap<&str, &Row> = e.rows.iter().map(|r| (r.key.as_str(), r)).collect();
        for (key, a, eirp) in &base_keys {
            let now = by_key.get(key.as_str())?; // lost its feed
            if !p.in_scope[*a] && (now.eirp.unwrap_or(0.0) - eirp.unwrap_or(0.0)).abs() > 0.01 {
                return None;
            }
        }
        for (id, w) in &e.input_w {
            if let Some(r) = p.ratings.get(id) {
                if *w > r + EPS && *w > base.input_w.get(id).copied().unwrap_or(0.0) + EPS {
                    return None;
                }
            }
        }
        let (mut out, mut db) = (0.0, 0.0);
        for r in e.rows.iter().filter(|r| p.in_scope[r.antenna]) {
            let o = p.off(r);
            if o > EPS {
                out += 1.0;
            }
            db += o;
        }
        // an antenna in scope that had no feed and still has none counts as out on
        // every band and as far short (UNFED_DB per band): connecting it always ranks
        // better, even when it is then still a little weak
        for a in (0..p.ids.len()).filter(|a| p.in_scope[*a] && !fed.contains(a)) {
            if !e.rows.iter().any(|r| r.antenna == a) {
                out += p.carriers.len() as f64;
                db += UNFED_DB * p.carriers.len() as f64;
            }
        }
        let excess = p.balance.map_or(0.0, |b| p.spread(&e.rows).iter().map(|s| (s - b).max(0.0)).sum());
        Some([out, round(db, 3), round(excess, 3)])
    };
    let base_score = score_of(&base).ok_or("dasRepair: the design is refused against itself")?;
    let before: Vec<Value> = base.rows.iter().map(&row_json).collect();
    if base_score.iter().all(|v| *v <= EPS) {
        return Ok(json!({ "engine": crate::engine(), "status": "in-range", "problems": [], "before": before, "after": before,
                           "changes": [], "unmet": [], "spreadDb": p.spread(&base.rows), "evaluated": 0 }));
    }

    let mut best = State { changes: vec![], rows: base.rows.clone(), score: base_score };
    let mut beam = vec![best.clone()];
    let mut done = 0usize;
    for _ in 0..max_changes {
        let mut next: Vec<State> = Vec::new();
        let mut seen: HashSet<Vec<usize>> = HashSet::new();
        for state in &beam {
            let used: HashSet<&str> = state.changes.iter().flat_map(|&i| cands[i].uses.iter().map(String::as_str)).collect();
            for v in 0..cands.len() {
                if cands[v].uses.iter().any(|u| used.contains(u.as_str())) {
                    continue;
                }
                let mut changes = state.changes.clone();
                changes.push(v);
                changes.sort_unstable();
                if !seen.insert(changes.clone()) {
                    continue;
                }
                let result = build(&net, &cands, &changes).and_then(|n| p.evaluate(&n).ok()).and_then(|e| score_of(&e).map(|s| (e.rows, s)));
                done += 1;
                if done % 40 == 0 {
                    progress(done);
                }
                let Some((rows, score)) = result else { continue };
                // every change must help
                if !better(&score, &state.score) {
                    continue;
                }
                next.push(State { changes, rows, score });
            }
        }
        if next.is_empty() {
            break;
        }
        next.sort_by(|a, b| {
            let (x, y) = (rank(a, &cands), rank(b, &cands));
            if better(&x, &y) {
                std::cmp::Ordering::Less
            } else if better(&y, &x) {
                std::cmp::Ordering::Greater
            } else {
                a.changes.cmp(&b.changes)
            }
        });
        next.truncate(beam_width);
        beam = next;
        if better(&rank(&beam[0], &cands), &rank(&best, &cands)) {
            best = beam[0].clone();
        }
        if best.score.iter().all(|v| *v <= EPS) {
            break; // every requirement met: more changes cannot be fewer
        }
    }

    let after: Vec<Value> = best.rows.iter().map(&row_json).collect();
    let unmet: Vec<Value> = best
        .rows
        .iter()
        .filter(|r| p.in_scope[r.antenna] && p.off(r) > EPS)
        .map(|r| {
            let (min, max) = p.limits[r.carrier];
            let e = r.eirp.unwrap_or(0.0);
            json!({ "key": r.key, "low": e < min, "gapDb": round(if e < min { min - e } else { e - max }, 1) })
        })
        .collect();
    Ok(json!({ "engine": crate::engine(), "status": "done", "problems": [], "before": before, "after": after,
               "changes": best.changes, "unmet": unmet, "spreadDb": p.spread(&best.rows), "evaluated": done }))
}
