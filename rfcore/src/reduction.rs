//! Op `coverageCheck`: a floor's predicted coverage rebuilt from each antenna's
//! own map (the real prediction, `antennaRsrpDbm`), with antennas at other
//! EIRPs or taken out. The propagation of each antenna is unchanged by that,
//! so its map moves by its EIRP change: this is the real prediction of the
//! changed design, not an estimate.
//!
//! Request:
//! `{ rsrpDbm, coveragePct, roomMinPct?, combining: "sum"|"max",
//!    cellRoom: [room index or -1, per cell of the floor area],
//!    otherDbm: [dBm or null, per cell: the signal of everything else (other floors' antennas)],
//!    antennas: [{ id, dbm: [dBm or null per cell], deltaDb }], rank? }`
//!
//! Result: `{ coveredPct, rooms: [{ room, coveredPct }], worstRoomPct, pass,
//!   ranking?: [{ id, coveredPct, worstRoomPct, pass }] }`, ranking the
//! antennas by how little the floor needs each (taken out, the others as they
//! are): passing first, then the most coverage left.

use crate::js::finite;
use serde_json::{json, Value};

// as the app's RF verification (dasVerify.js)
const TOL: f64 = 0.05;
const NONE_DBM: f64 = -200.0;

fn num(v: &Value, k: &str) -> Option<f64> {
    finite(v.get(k))
}

fn grid(v: Option<&Value>, n: usize) -> Vec<f64> {
    let mut out = vec![f64::NEG_INFINITY; n];
    if let Some(a) = v.and_then(Value::as_array) {
        for (i, x) in a.iter().take(n).enumerate() {
            if let Some(d) = x.as_f64().filter(|d| d.is_finite() && *d > NONE_DBM) {
                out[i] = d;
            }
        }
    }
    out
}

fn watts(dbm: f64) -> f64 {
    if dbm.is_finite() { 10f64.powf(dbm / 10.0) } else { 0.0 }
}

struct Check {
    covered: f64,
    rooms: Vec<(usize, f64)>,
    worst: f64,
    pass: bool,
}

fn judge(level: &[f64], room_of: &[i64], rooms: usize, threshold: f64, coverage: f64, room_min: Option<f64>) -> Check {
    let n = level.len().max(1);
    let mut hit = 0usize;
    let mut per = vec![(0usize, 0usize); rooms];
    for (i, v) in level.iter().enumerate() {
        let ok = *v >= threshold;
        hit += ok as usize;
        if let Some(r) = usize::try_from(room_of[i]).ok().filter(|r| *r < rooms) {
            per[r].1 += 1;
            per[r].0 += ok as usize;
        }
    }
    let covered = 100.0 * hit as f64 / n as f64;
    let rooms: Vec<(usize, f64)> = per.iter().enumerate().filter(|(_, (_, t))| *t > 0).map(|(r, (h, t))| (r, 100.0 * *h as f64 / *t as f64)).collect();
    let worst = rooms.iter().map(|r| r.1).fold(100.0, f64::min);
    let pass = covered >= coverage - TOL && room_min.map_or(true, |m| worst >= m - TOL);
    Check { covered, rooms, worst, pass }
}

pub fn check(req: &Value) -> Result<Value, String> {
    let room_of: Vec<i64> = req.get("cellRoom").and_then(Value::as_array).ok_or("coverageCheck: cellRoom is required")?
        .iter().map(|x| x.as_i64().unwrap_or(-1)).collect();
    let n = room_of.len();
    if n == 0 {
        return Err("coverageCheck: the floor has no predicted cells".into());
    }
    let threshold = num(req, "rsrpDbm").ok_or("coverageCheck: rsrpDbm is required")?;
    let coverage = num(req, "coveragePct").unwrap_or(95.0);
    let room_min = num(req, "roomMinPct");
    let max = req.get("combining").and_then(Value::as_str) == Some("max");
    let rooms = room_of.iter().copied().max().unwrap_or(-1).max(-1) as i64 + 1;
    let rooms = rooms as usize;
    let other = grid(req.get("otherDbm"), n);
    let antennas: Vec<(String, Vec<f64>)> = req.get("antennas").and_then(Value::as_array).map_or(&[][..], |a| a.as_slice()).iter().map(|a| {
        let delta = num(a, "deltaDb").unwrap_or(0.0);
        let g = grid(a.get("dbm"), n).into_iter().map(|d| d + delta).collect();
        (a.get("id").and_then(Value::as_str).unwrap_or("").to_string(), g)
    }).collect();

    // the floor's level per cell: all antennas, and what each one adds
    let mut total = vec![0.0; n]; // sum: watts; max: the strongest (dBm), second strongest kept for "without"
    let mut first = vec![f64::NEG_INFINITY; n];
    let mut second = vec![f64::NEG_INFINITY; n];
    for i in 0..n {
        if max {
            first[i] = other[i];
        } else {
            total[i] = watts(other[i]);
        }
    }
    for (_, g) in &antennas {
        for i in 0..n {
            if max {
                if g[i] > first[i] {
                    second[i] = first[i];
                    first[i] = g[i];
                } else if g[i] > second[i] {
                    second[i] = g[i];
                }
            } else {
                total[i] += watts(g[i]);
            }
        }
    }
    let as_dbm = |w: f64| if w > 0.0 { 10.0 * w.log10() } else { f64::NEG_INFINITY };
    let level: Vec<f64> = (0..n).map(|i| if max { first[i] } else { as_dbm(total[i]) }).collect();
    let now = judge(&level, &room_of, rooms, threshold, coverage, room_min);

    let mut out = json!({
        "coveredPct": now.covered,
        "rooms": now.rooms.iter().map(|(r, p)| json!({ "room": r, "coveredPct": p })).collect::<Vec<_>>(),
        "worstRoomPct": now.worst,
        "pass": now.pass,
    });
    if req.get("rank").and_then(Value::as_bool) == Some(true) {
        let mut ranking: Vec<(String, Check)> = antennas.iter().map(|(id, g)| {
            let without: Vec<f64> = (0..n).map(|i| {
                if max {
                    if g[i] >= first[i] { second[i] } else { first[i] }
                } else {
                    as_dbm((total[i] - watts(g[i])).max(0.0))
                }
            }).collect();
            (id.clone(), judge(&without, &room_of, rooms, threshold, coverage, room_min))
        }).collect();
        ranking.sort_by(|a, b| b.1.pass.cmp(&a.1.pass).then(b.1.covered.total_cmp(&a.1.covered)).then(b.1.worst.total_cmp(&a.1.worst)));
        out["ranking"] = Value::Array(ranking.iter().map(|(id, c)| json!({ "id": id, "coveredPct": c.covered, "worstRoomPct": c.worst, "pass": c.pass })).collect());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    // three cells in two rooms; antenna a covers cells 0-1, b covers 1-2, c is weak everywhere
    fn req(rank: bool, coverage: f64) -> Value {
        json!({
            "rsrpDbm": -95, "coveragePct": coverage, "combining": "sum", "rank": rank,
            "cellRoom": [0, 0, 1], "otherDbm": [null, null, null],
            "antennas": [
                { "id": "a", "dbm": [-80, -90, -120], "deltaDb": 0 },
                { "id": "b", "dbm": [-120, -90, -80], "deltaDb": 0 },
                { "id": "c", "dbm": [-110, -110, -110], "deltaDb": 0 },
            ],
        })
    }

    #[test]
    fn coverage_and_the_least_needed_antenna() {
        let r = check(&req(true, 100.0)).unwrap();
        assert_eq!(r["pass"], true);
        assert!((r["coveredPct"].as_f64().unwrap() - 100.0).abs() < 1e-9);
        // c adds nothing: it can go; a or b cannot
        let rank = r["ranking"].as_array().unwrap();
        assert_eq!(rank[0]["id"], "c");
        assert_eq!(rank[0]["pass"], true);
        assert_eq!(rank[1]["pass"], false);
    }

    #[test]
    fn an_eirp_change_moves_the_antenna_map() {
        let mut r = req(false, 100.0);
        r["antennas"][0]["deltaDb"] = json!(-20.0); // a 20 dB lower: cell 0 lost
        let out = check(&r).unwrap();
        assert_eq!(out["pass"], false);
        assert!((out["coveredPct"].as_f64().unwrap() - 66.666).abs() < 0.01);
        // one room short of a per-room minimum
        r["coveragePct"] = json!(60.0);
        r["roomMinPct"] = json!(60.0);
        let out = check(&r).unwrap();
        assert_eq!(out["pass"], false, "room 0 has 50 %");
        assert!((out["worstRoomPct"].as_f64().unwrap() - 50.0).abs() < 1e-9);
    }

    #[test]
    fn strongest_antenna_view() {
        let mut r = req(true, 100.0);
        r["combining"] = json!("max");
        let out = check(&r).unwrap();
        assert_eq!(out["pass"], true);
        assert_eq!(out["ranking"][0]["id"], "c");
    }
}
