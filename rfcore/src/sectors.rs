//! Sectors and combiner outputs for a whole building (capacity and power).
//!
//! Two questions an in-building DAS plan answers before the floors are cabled:
//! 1. **Sectors (capacity).** One sector serves only so many users at the busy
//!    hour. The floors (lowest first) are cut into the fewest groups of
//!    neighbouring floors that each stay within the sector limit; among those
//!    cuts the one with the lightest busiest sector is taken. A floor that alone
//!    exceeds the limit needs several sectors on that floor (named, not split).
//! 2. **Combiner outputs (power).** Each sector's signals are combined (POI /
//!    hybrid combiner); every combiner output feeds a zone of neighbouring
//!    floors through the riser, a coupler per floor. A zone grows while every
//!    floor in it still gets what it needs: the output power less the share
//!    split off for the floors of the zone, the couplers' excess loss and the
//!    riser cable. The fewest zones, then the combiner with the fewest outputs
//!    that has enough inputs and outputs; when no combiner has enough outputs a
//!    splitter after one output is named.
//!
//! Request (`op: "sectorPlan"`):
//! ```text
//! { floors: [{ id, name, users, requiredDbm, riserM }],   (lowest first)
//!   sectorUsers, outputDbm, signals,
//!   couplerExcessDb?, riserDbPerM?,
//!   combiners: [{ id, name, inputs, outputs, lossDb }] }
//! ```
//! `outputDbm` is the strongest power one combiner input sends on its weakest
//! band; `requiredDbm` what a floor needs at its feed (its design, or an estimate).
//! Answer: `{ sectors: [{ floors, users, loadPct, combiner, zones: [{ floors,
//! marginDb }], splitAfter? }], warnings }`.

use crate::js::{finite, jnum, text};
use serde_json::{json, Value};

const EPS: f64 = 1e-9;

struct Floor {
    id: String,
    name: String,
    users: f64,
    need: f64,
    riser: f64,
}

struct Combiner {
    id: String,
    name: String,
    inputs: usize,
    outputs: usize,
    loss: f64,
}

fn num(v: &Value, k: &str) -> Option<f64> {
    finite(v.get(k))
}

fn list<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v.get(k).and_then(Value::as_array).map_or(&[], |a| a.as_slice())
}

/// The cut of `users` (in order) into `k` neighbouring groups with the lightest
/// heaviest group: the index after each group.
fn balanced(users: &[f64], k: usize) -> Vec<usize> {
    let n = users.len();
    let pre: Vec<f64> = std::iter::once(0.0).chain(users.iter().scan(0.0, |s, u| { *s += u; Some(*s) })).collect();
    // best[j][i]: the heaviest group of the best cut of the first i floors into j groups
    let mut best = vec![vec![f64::INFINITY; n + 1]; k + 1];
    let mut from = vec![vec![0usize; n + 1]; k + 1];
    best[0][0] = 0.0;
    for j in 1..=k {
        for i in j..=n {
            for s in (j - 1)..i {
                let v = best[j - 1][s].max(pre[i] - pre[s]);
                if v < best[j][i] - EPS {
                    best[j][i] = v;
                    from[j][i] = s;
                }
            }
        }
    }
    let mut ends = vec![];
    let mut i = n;
    for j in (1..=k).rev() {
        ends.push(i);
        i = from[j][i];
    }
    ends.reverse();
    ends
}

/// Power each floor of a zone gets from one output: an equal share for each
/// floor, the couplers' excess loss and the riser cable up to it.
fn zone_margin(floors: &[Floor], out: f64, excess: f64, per_m: f64) -> f64 {
    let m = floors.len() as f64;
    let mut riser = 0.0;
    let mut worst = f64::INFINITY;
    for (i, f) in floors.iter().enumerate() {
        riser += f.riser;
        let got = out - 10.0 * libm::log10(m) - excess * (i as f64 + 1.0).min(m - 1.0).max(0.0) - per_m * riser;
        worst = worst.min(got - f.need);
    }
    worst
}

pub fn plan(req: &Value) -> Result<Value, String> {
    let floors: Vec<Floor> = list(req, "floors").iter().map(|f| Floor {
        id: text(f.get("id")),
        name: text(f.get("name")),
        users: num(f, "users").unwrap_or(0.0).max(0.0),
        need: num(f, "requiredDbm").unwrap_or(f64::NEG_INFINITY),
        riser: num(f, "riserM").unwrap_or(0.0).max(0.0),
    }).collect();
    if floors.is_empty() {
        return Err("sectorPlan: no floors".into());
    }
    let limit = num(req, "sectorUsers").filter(|v| *v > 0.0).ok_or("sectorPlan: sectorUsers must be above 0")?;
    let signals = num(req, "signals").unwrap_or(1.0).max(1.0) as usize;
    let excess = num(req, "couplerExcessDb").unwrap_or(0.5).max(0.0);
    let per_m = num(req, "riserDbPerM").unwrap_or(0.0).max(0.0);
    let mut combiners: Vec<Combiner> = list(req, "combiners").iter().map(|c| Combiner {
        id: text(c.get("id")),
        name: text(c.get("name")),
        inputs: num(c, "inputs").unwrap_or(1.0).max(1.0) as usize,
        outputs: num(c, "outputs").unwrap_or(1.0).max(1.0) as usize,
        loss: num(c, "lossDb").unwrap_or(0.0),
    }).filter(|c| c.inputs >= signals).collect();
    combiners.sort_by(|a, b| a.outputs.cmp(&b.outputs).then(a.loss.total_cmp(&b.loss)));
    let source = num(req, "outputDbm");

    let mut warnings: Vec<String> = vec![];
    // a floor busier than one sector
    for f in &floors {
        if f.users > limit + EPS {
            let k = (f.users / limit).ceil();
            warnings.push(format!("{} has about {:.0} busy-hour users: more than one sector ({:.0} users) serves. It needs {:.0} sectors on the floor (zones of the floor).", f.name, f.users, limit, k));
        }
    }
    // 1. sectors: the fewest groups of neighbouring floors within the limit (a floor over the limit counts as its own)
    let users: Vec<f64> = floors.iter().map(|f| f.users).collect();
    let mut k = 1;
    let mut load = 0.0;
    for u in &users {
        if load > 0.0 && load + u > limit + EPS {
            k += 1;
            load = 0.0;
        }
        load += u;
    }
    let k = k.min(floors.len());
    let ends = balanced(&users, k);

    let mut sectors = vec![];
    let mut start = 0;
    for (si, end) in ends.iter().enumerate() {
        let group = &floors[start..*end];
        let total: f64 = group.iter().map(|f| f.users).sum();
        // 2. zones: each combiner output feeds neighbouring floors while every one of them gets enough
        let mut picked: Option<(&Combiner, Vec<(usize, usize, f64)>)> = None;
        let mut fallback: Option<Vec<(usize, usize, f64)>> = None;
        let zones_for = |loss: f64| -> Vec<(usize, usize, f64)> {
            let mut zones = vec![];
            let Some(src) = source else { return vec![(0, group.len(), f64::NAN)] };
            let out = src - loss;
            let mut a = 0;
            while a < group.len() {
                let mut b = a + 1;
                while b < group.len() && zone_margin(&group[a..b + 1], out, excess, per_m) >= -EPS {
                    b += 1;
                }
                zones.push((a, b, zone_margin(&group[a..b], out, excess, per_m)));
                a = b;
            }
            zones
        };
        for c in &combiners {
            let z = zones_for(c.loss);
            if z.len() <= c.outputs {
                picked = Some((c, z));
                break;
            }
        }
        if picked.is_none() {
            // no combiner has outputs enough: the largest one, a splitter after its outputs
            if let Some(c) = combiners.last() {
                fallback = Some(zones_for(c.loss));
            } else {
                fallback = Some(zones_for(0.0));
            }
        }
        let (comb, zones) = match (&picked, &fallback) {
            (Some((c, z)), _) => (Some(*c), z.clone()),
            (None, Some(z)) => (combiners.last(), z.clone()),
            _ => (None, vec![]),
        };
        let short: Vec<String> = zones.iter().filter(|z| z.2.is_finite() && z.2 < -EPS && z.1 - z.0 == 1).map(|z| group[z.0].name.clone()).collect();
        for name in &short {
            warnings.push(format!("{name} gets too little even on its own combiner output: it needs more power (a stronger BTS or radio unit) or a lower minimum EIRP."));
        }
        let split_after = match comb {
            Some(c) if zones.len() > c.outputs => Some((zones.len() - c.outputs + 1) as f64),
            _ => None,
        };
        if comb.is_none() {
            warnings.push(format!("No combiner in the catalogue takes {signals} inputs: add one, or tick it in the equipment list."));
        }
        sectors.push(json!({
            "index": si + 1,
            "floors": group.iter().map(|f| f.id.clone()).collect::<Vec<_>>(),
            "floorNames": group.iter().map(|f| f.name.clone()).collect::<Vec<_>>(),
            "users": (total * 10.0).round() / 10.0,
            "loadPct": (1000.0 * total / limit).round() / 10.0,
            "combiner": comb.map(|c| json!({ "id": c.id, "name": c.name, "inputs": c.inputs, "outputs": c.outputs, "lossDb": c.loss })),
            "zones": zones.iter().enumerate().map(|(i, z)| json!({
                "output": i + 1,
                "floors": group[z.0..z.1].iter().map(|f| f.id.clone()).collect::<Vec<_>>(),
                "floorNames": group[z.0..z.1].iter().map(|f| f.name.clone()).collect::<Vec<_>>(),
                "marginDb": jnum(z.2.is_finite().then_some((z.2 * 10.0).round() / 10.0)),
            })).collect::<Vec<_>>(),
            "splitAfter": jnum(split_after),
        }));
        start = *end;
    }
    Ok(json!({ "sectors": sectors, "warnings": warnings, "sectorUsers": limit }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn floors(users: &[f64], need: f64) -> Value {
        Value::Array(users.iter().enumerate().map(|(i, u)| json!({ "id": format!("f{i}"), "name": format!("Floor {i}"), "users": u, "requiredDbm": need, "riserM": 3.5 })).collect())
    }
    fn combiners() -> Value {
        json!([
            { "id": "c21", "name": "2x1", "inputs": 2, "outputs": 1, "lossDb": 3.8 },
            { "id": "c44", "name": "4x4", "inputs": 4, "outputs": 4, "lossDb": 7.0 },
        ])
    }

    #[test]
    fn floors_are_grouped_into_the_fewest_balanced_sectors() {
        let r = plan(&json!({ "floors": floors(&[60.0, 60.0, 60.0, 60.0, 60.0], 20.0), "sectorUsers": 150.0, "outputDbm": 46.0, "signals": 2, "combiners": combiners() })).unwrap();
        let s = r["sectors"].as_array().unwrap();
        // 300 users, 150 per sector: whole floors of 60 cannot make two groups of 150, so three groups
        assert_eq!(s.len(), 3, "{r}");
        for x in s {
            assert!(x["users"].as_f64().unwrap() <= 150.0);
        }
    }

    #[test]
    fn a_strong_output_feeds_several_floors_and_a_weak_one_fewer() {
        let strong = plan(&json!({ "floors": floors(&[10.0; 6], 20.0), "sectorUsers": 1000.0, "outputDbm": 46.0, "signals": 2, "combiners": combiners() })).unwrap();
        let weak = plan(&json!({ "floors": floors(&[10.0; 6], 20.0), "sectorUsers": 1000.0, "outputDbm": 33.0, "signals": 2, "combiners": combiners() })).unwrap();
        let zones = |r: &Value| r["sectors"][0]["zones"].as_array().unwrap().len();
        assert!(zones(&strong) < zones(&weak), "{strong} {weak}");
        // each zone's floors all get what they need
        for z in weak["sectors"][0]["zones"].as_array().unwrap() {
            assert!(z["marginDb"].as_f64().unwrap() >= -1e-6, "{z}");
        }
        // one output is enough for the strong case: the 2x1 combiner
        assert_eq!(strong["sectors"][0]["combiner"]["id"], "c21");
    }

    #[test]
    fn a_floor_busier_than_a_sector_and_a_floor_without_power_are_named() {
        let r = plan(&json!({ "floors": floors(&[400.0, 10.0], 60.0), "sectorUsers": 150.0, "outputDbm": 40.0, "signals": 2, "combiners": combiners() })).unwrap();
        let w = r["warnings"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect::<Vec<_>>().join(" | ");
        assert!(w.contains("Floor 0 has about 400"), "{w}");
        assert!(w.contains("gets too little"), "{w}");
    }
}
