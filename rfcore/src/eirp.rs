//! Fix EIRP: bring every antenna's EIRP inside its band's range with the fewest
//! equipment changes on an existing design.
//!
//! The planner describes the design as an rf-signal-flow contract and every
//! change it may make (a coupler port swap, another coupler, splitter or
//! combiner model, another cable type, an attenuator before an antenna) as a
//! field-level edit of that contract. This search decides which changes to
//! make:
//! - every candidate design is evaluated with the signal-flow engine for every
//!   band, using the application's antenna feed rules;
//! - single changes first, then combinations (a beam search);
//! - designs are ranked by antennas out of range, total dB outside the range,
//!   number of changes, cost of the changes, and how far EIRPs moved;
//! - a design is refused when any antenna on any band ends further outside its
//!   range than it was, when an antenna loses its feed, when an antenna outside
//!   the scope (another floor) changes, or when a part is loaded above its
//!   power rating beyond what it already carried.
//!
//! Request (`op: "eirpOptimize"`):
//! ```text
//! { network: <rf-signal-flow input>, carrierIds: [..],
//!   antennas: [{ id, inScope, sectorId }],          // sectorId: the antenna's default sector
//!   limits: { <carrierId>: { min, max } },          // dBm EIRP, every band in carrierIds
//!   candidates: [{ key, text, cost, edit: { components: [..], cables: [..] } }],
//!   maxChanges: 4, beamWidth: 6 }
//! ```
//! An edit entry is `{ add: <item> }` or `{ id, set: { field: value | null } }`.
//! Result: `{ engine, status: "blocked" | "in-range" | "done", problems,
//! before: [row], after: [row], changes: [candidate index], unmet: [{ key, gapDb, low }],
//! evaluated }` with rows `{ key, antennaId, carrierId, portDbm, gainDbi, eirpDbm }`.

use crate::contract::{apply_edits, Contract, Edit};
use crate::feeds::feeds_of;
use crate::flow::evaluate;
use crate::js::{dbm_to_watts, finite, jnum, text, truthy};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const EPS: f64 = 1e-6;

/// `Math.round(v * 10^d) / 10^d`.
fn round(v: f64, d: i32) -> f64 {
    let k = libm::pow(10.0, f64::from(d));
    libm::floor(v * k + 0.5) / k
}

#[derive(Clone, Debug)]
pub struct Row {
    pub key: String,
    pub antenna: usize,
    pub carrier: usize,
    pub port_dbm: f64,
    pub gain: Option<f64>,
    pub eirp: Option<f64>,
}

struct Antenna {
    id: String,
    in_scope: bool,
}

struct Candidate {
    key: String,
    text: String,
    cost: f64,
    edit: Edit,
}

struct Problem {
    carriers: Vec<String>,
    limits: Vec<(f64, f64)>,
    antennas: Vec<Antenna>,
    default_sector: HashMap<String, Value>,
    ratings: HashMap<String, f64>,
}

struct Eval {
    rows: Vec<Row>,
    input_w: HashMap<String, f64>,
}

impl Problem {
    fn off(&self, row: &Row, eirp: Option<f64>) -> f64 {
        let (min, max) = self.limits[row.carrier];
        match eirp {
            None => 0.0,
            Some(e) => (min - e).max(e - max).max(0.0),
        }
    }

    /// EIRP rows of every antenna and band, or the first reason the design is refused.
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
            for (ai, a) in self.antennas.iter().enumerate() {
                let Some(feed) = feeds.get(&a.id) else { continue };
                rows.push(Row {
                    key: format!("{}|{}", a.id, carrier),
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
}

#[derive(Clone)]
struct Scored {
    changes: Vec<usize>,
    rows: Vec<Row>,
    score: [f64; 5],
}

fn better(a: &[f64; 5], b: &[f64; 5]) -> bool {
    for i in 0..5 {
        if (a[i] - b[i]).abs() > EPS {
            return a[i] < b[i];
        }
    }
    false
}

fn row_json(p: &Problem, r: &Row) -> Value {
    json!({ "key": r.key, "antennaId": p.antennas[r.antenna].id, "carrierId": p.carriers[r.carrier],
            "portDbm": r.port_dbm, "gainDbi": jnum(r.gain), "eirpDbm": jnum(r.eirp) })
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Array(a)) => a,
        _ => &[],
    }
}

/// Run the optimisation. `progress(evaluated)` is called every 40 designs.
pub fn optimize(req: &Value, progress: &mut dyn FnMut(usize)) -> Result<Value, String> {
    let net = Contract::parse(req.get("network").ok_or("eirpOptimize: network is required")?);
    let carriers: Vec<String> = list(req, "carrierIds").iter().map(|c| text(Some(c))).collect();
    if carriers.is_empty() {
        return Err("eirpOptimize: carrierIds is empty".into());
    }
    let mut limits = Vec::new();
    for c in &carriers {
        let l = req.get("limits").and_then(|l| l.get(c));
        let (min, max) = (finite(l.and_then(|l| l.get("min"))), finite(l.and_then(|l| l.get("max"))));
        match (min, max) {
            (Some(a), Some(b)) if a <= b => limits.push((a, b)),
            _ => return Err(format!("eirpOptimize: carrier {c} needs a minimum EIRP at or below the maximum")),
        }
    }
    let antennas: Vec<Antenna> = list(req, "antennas").iter().map(|a| Antenna { id: text(a.get("id")), in_scope: truthy(a.get("inScope")) }).collect();
    let default_sector: HashMap<String, Value> = list(req, "antennas").iter().map(|a| (text(a.get("id")), a.get("sectorId").cloned().unwrap_or(Value::Null))).collect();
    let mut candidates = Vec::new();
    for c in list(req, "candidates") {
        candidates.push(Candidate {
            key: text(c.get("key")),
            text: text(c.get("text")),
            cost: finite(c.get("cost")).unwrap_or(0.0),
            edit: Edit::parse(c.get("edit").unwrap_or(&Value::Null))?,
        });
    }
    let max_changes = finite(req.get("maxChanges")).unwrap_or(4.0).max(0.0) as usize;
    let beam_width = finite(req.get("beamWidth")).unwrap_or(6.0).max(1.0) as usize;
    // a part's rating: the components that carry one, other than antennas and sources
    let ratings: HashMap<String, f64> =
        net.components.iter().filter(|c| c.ctype != "antenna" && c.ctype != "bts").filter_map(|c| c.max_power_w.map(|w| (c.id.clone(), w))).collect();
    let p = Problem { carriers, limits, antennas, default_sector, ratings };

    let base = match p.evaluate(&net) {
        Ok(b) => b,
        Err(problem) => return Ok(json!({ "engine": crate::engine(), "status": "blocked", "problems": [problem], "evaluated": 0 })),
    };
    let base_by_key: Vec<&Row> = base.rows.iter().collect();
    let before: Vec<Value> = base.rows.iter().map(|r| row_json(&p, r)).collect();

    // score of a design against the baseline; None when it is refused
    let score_of = |eval: &Eval| -> Option<[f64; 5]> {
        let by_key: HashMap<&str, &Row> = eval.rows.iter().map(|r| (r.key.as_str(), r)).collect();
        let (mut unmet, mut error, mut moved) = (0.0, 0.0, 0.0);
        for old in &base_by_key {
            let now = by_key.get(old.key.as_str())?; // an antenna lost its feed
            let e = p.off(now, now.eirp);
            let delta = (now.eirp.unwrap_or(0.0) - old.eirp.unwrap_or(0.0)).abs();
            let in_scope = p.antennas[old.antenna].in_scope;
            // a floor run leaves every other floor exactly as it was
            if !in_scope && delta > 0.01 {
                return None;
            }
            // no antenna on any band ends further outside the range than it was
            if e > p.off(old, old.eirp) + EPS {
                return None;
            }
            if in_scope {
                if e > EPS {
                    unmet += 1.0;
                }
                error += e;
            }
            moved += delta;
        }
        for (id, w) in &eval.input_w {
            if let Some(rating) = p.ratings.get(id) {
                if *w > rating + EPS && *w > base.input_w.get(id).copied().unwrap_or(0.0) + EPS {
                    return None;
                }
            }
        }
        Some([unmet, round(error, 3), 0.0, 0.0, round(moved, 3)])
    };
    let base_score = score_of(&base).ok_or("eirpOptimize: the design is refused against itself")?;
    let out_of_range = base.rows.iter().any(|r| p.antennas[r.antenna].in_scope && p.off(r, r.eirp) > EPS);
    if !out_of_range {
        return Ok(json!({ "engine": crate::engine(), "status": "in-range", "problems": [], "before": before, "after": before,
                           "changes": [], "unmet": [], "evaluated": 0 }));
    }

    let scored = |s: &Scored| -> [f64; 5] {
        [s.score[0], s.score[1], s.changes.len() as f64, s.changes.iter().map(|&i| candidates[i].cost).sum(), s.score[4]]
    };
    let mut best = Scored { changes: vec![], rows: base.rows.clone(), score: base_score };
    let mut beam = vec![best.clone()];
    let mut done = 0usize;
    for _depth in 1..=max_changes {
        let mut next: Vec<Scored> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        for state in &beam {
            let used: HashSet<&str> = state.changes.iter().map(|&i| candidates[i].key.as_str()).collect();
            for v in 0..candidates.len() {
                if used.contains(candidates[v].key.as_str()) {
                    continue;
                }
                let mut changes = state.changes.clone();
                changes.push(v);
                changes.sort_by(|a, b| {
                    let ka = format!("{}{}", candidates[*a].key, candidates[*a].text);
                    let kb = format!("{}{}", candidates[*b].key, candidates[*b].text);
                    ka.cmp(&kb)
                });
                let signature = changes.iter().map(|&i| format!("{}={}", candidates[i].key, candidates[i].text)).collect::<Vec<_>>().join("|");
                if seen.contains(&signature) {
                    continue;
                }
                let edits: Vec<&Edit> = changes.iter().map(|&i| &candidates[i].edit).collect();
                let result = apply_edits(&net, &edits).and_then(|n| p.evaluate(&n).ok()).and_then(|e| score_of(&e).map(|s| (e.rows, s)));
                done += 1;
                if done % 40 == 0 {
                    progress(done);
                }
                let Some((rows, score)) = result else { continue };
                // a change must help: no worse than the state it extends on outages and dB
                if score[0] > state.score[0] || (score[0] == state.score[0] && score[1] >= state.score[1] - EPS) {
                    continue;
                }
                seen.insert(signature);
                next.push(Scored { changes, rows, score });
            }
        }
        if next.is_empty() {
            break;
        }
        next.sort_by(|a, b| {
            let (sa, sb) = (scored(a), scored(b));
            if better(&sa, &sb) {
                std::cmp::Ordering::Less
            } else if better(&sb, &sa) {
                std::cmp::Ordering::Greater
            } else {
                std::cmp::Ordering::Equal
            }
        });
        next.truncate(beam_width);
        beam = next;
        if better(&scored(&beam[0]), &scored(&best)) {
            best = beam[0].clone();
        }
        if best.score[0] == 0.0 {
            break; // every antenna in range: more changes cannot be fewer
        }
    }

    let after: Vec<Value> = best.rows.iter().map(|r| row_json(&p, r)).collect();
    let unmet: Vec<Value> = best
        .rows
        .iter()
        .filter(|r| p.antennas[r.antenna].in_scope && p.off(r, r.eirp) > EPS)
        .map(|r| {
            let (min, max) = p.limits[r.carrier];
            let e = r.eirp.unwrap_or(0.0);
            let low = e < min;
            json!({ "key": r.key, "low": low, "gapDb": round(if low { min - e } else { e - max }, 1) })
        })
        .collect();
    Ok(json!({ "engine": crate::engine(), "status": "done", "problems": [], "before": before, "after": after,
               "changes": best.changes, "unmet": unmet, "evaluated": done }))
}
