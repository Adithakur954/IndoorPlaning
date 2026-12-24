//! Cellular RF engine.
//!
//! One crate for every place the cellular RF network is calculated:
//! - the planner loads it as WebAssembly (`npm run rf:build`, see
//!   scripts/build-rf-wasm.mjs) and calls it through `rf_call` with JSON requests;
//! - the Rust service links it natively (`POST /api/cellular/rf`).
//!
//! Requests are `{ "op": ... }`:
//! - `meta`         engine identity and contract version
//! - `signalFlow`   `{ contract, carrierIds? }` → the rf-signal-flow result
//!   (contracts/rf-signal-flow/README.md), equal to the JavaScript and Python engines
//! - `antennaFeeds` `{ contract, carrierId, defaultSectors? }` → `{ feeds, error? }`:
//!   each antenna's input power with the application's combination rules
//! - `eirpOptimize` the Fix EIRP search (see [`eirp`])
//! - `dasAutoDesign` Automatic DAS Design of a floor, `rankConnections` the parts
//!   a cable can go to, best first (see [`autodesign`])
//! - `dasRepair`    repair an existing DAS with the fewest changes (see [`repair`])
//! - `coverageCheck` coverage of a floor rebuilt from each antenna's real map (see [`reduction`])
//! - `sectorPlan`   sectors by capacity and combiner outputs by power for a building (see [`sectors`])
//! - `patternParse` `{ files: [{ name, text }] }` → measured antenna patterns
//!   (`.msi`) read, checked and resampled for the prediction (see [`pattern`])
//!
//! A failed request answers `{ "error": text }`.

pub mod autodesign;
pub mod contract;
pub mod eirp;
pub mod feeds;
pub mod flow;
pub mod js;
pub mod pattern;
pub mod reduction;
pub mod repair;
pub mod sectors;
#[cfg(target_arch = "wasm32")]
mod wasm;

use serde_json::{json, Value};
use std::collections::HashMap;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

pub fn engine() -> Value {
    json!({ "name": "rf-core", "version": VERSION, "signalFlow": flow::engine() })
}

fn carrier_list(v: Option<&Value>) -> Option<Vec<String>> {
    match v {
        Some(Value::Array(a)) => Some(a.iter().map(|x| js::text(Some(x))).collect()),
        _ => None,
    }
}

/// One request; `progress` receives the number of designs evaluated by long runs.
pub fn handle_with(req: &Value, progress: &mut dyn FnMut(usize)) -> Value {
    let op = req.get("op").and_then(Value::as_str).unwrap_or("");
    let out: Result<Value, String> = match op {
        "meta" => Ok(json!({ "engine": engine() })),
        "signalFlow" => match req.get("contract") {
            Some(c) => {
                let net = contract::Contract::parse(c);
                let ids = carrier_list(req.get("carrierIds"));
                Ok(flow::evaluate(&net, ids.as_deref()).to_json())
            }
            None => Err("signalFlow: contract is required".into()),
        },
        "antennaFeeds" => match (req.get("contract"), req.get("carrierId")) {
            (Some(c), Some(id)) => {
                let net = contract::Contract::parse(c);
                let sectors: HashMap<String, Value> = match req.get("defaultSectors") {
                    Some(Value::Object(m)) => m.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
                    _ => HashMap::new(),
                };
                Ok(match feeds::carrier_feeds(&net, &js::text(Some(id)), &sectors) {
                    Ok(feeds) => {
                        let map: serde_json::Map<String, Value> = feeds
                            .into_iter()
                            .map(|(id, f)| {
                                let eirp = f.gain_dbi.map(|g| f.power_dbm + g);
                                (id, json!({ "powerDbm": f.power_dbm, "gainDbi": js::jnum(f.gain_dbi), "eirpDbm": js::jnum(eirp), "sectorId": f.sector }))
                            })
                            .collect();
                        json!({ "feeds": map })
                    }
                    Err(e) => json!({ "feeds": {}, "error": e }),
                })
            }
            _ => Err("antennaFeeds: contract and carrierId are required".into()),
        },
        "eirpOptimize" => eirp::optimize(req, progress),
        "dasAutoDesign" => autodesign::design(req, progress),
        "rankConnections" => autodesign::rank_connections(req),
        "dasRepair" => repair::repair(req, progress),
        "patternParse" => pattern::parse_request(req),
        "sectorPlan" => sectors::plan(req),
        "coverageCheck" => reduction::check(req),
        other => Err(format!("unknown op: {other}")),
    };
    out.unwrap_or_else(|e| json!({ "error": e }))
}

pub fn handle(req: &Value) -> Value {
    handle_with(req, &mut |_| {})
}

/// JSON bytes in, JSON bytes out.
pub fn handle_json(input: &[u8]) -> Vec<u8> {
    let out = match serde_json::from_slice::<Value>(input) {
        Ok(req) => {
            #[cfg(target_arch = "wasm32")]
            let v = handle_with(&req, &mut |done| wasm::progress(done));
            #[cfg(not(target_arch = "wasm32"))]
            let v = handle(&req);
            v
        }
        Err(e) => json!({ "error": format!("invalid request: {e}") }),
    };
    serde_json::to_vec(&out).unwrap_or_else(|e| format!("{{\"error\":\"{e}\"}}").into_bytes())
}
