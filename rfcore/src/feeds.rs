//! The input power each antenna gets for one carrier, with the application's
//! combination rules (src/infra/cellular/rfSignals.js `carrierFeeds`, Python
//! `antenna_feeds`). Every case the application refuses is refused here too, so
//! no caller is ever given an invented value.

use crate::contract::Contract;
use crate::flow::{evaluate, Flow};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Clone, Debug)]
pub struct Feed {
    pub power_dbm: f64,
    pub gain_dbi: Option<f64>,
    pub sector: Value,
}

/// Feeds of one carrier. `default_sector`: an antenna's sector for signals that
/// name none (the antenna's own, else the first sector), as the application uses.
pub fn carrier_feeds(net: &Contract, carrier_id: &str, default_sector: &HashMap<String, Value>) -> Result<BTreeMap<String, Feed>, String> {
    let flow = evaluate(net, Some(&[carrier_id.to_string()]));
    feeds_of(net, &flow, default_sector)
}

pub fn feeds_of(net: &Contract, flow: &Flow, default_sector: &HashMap<String, Value>) -> Result<BTreeMap<String, Feed>, String> {
    let occupied: HashSet<(&str, &str)> = net
        .cables
        .iter()
        .filter_map(|c| Some((c.from.component.as_deref()?, c.from.port.as_deref()?)))
        .collect();
    for s in &flow.signals {
        let connected = s.port_ids.iter().any(|p| occupied.contains(&(s.bts_id.as_str(), p.as_str())));
        if connected && matches!(s.status.as_str(), "unsupported" | "invalid" | "unevaluated") {
            let why = if s.reasons.is_empty() { s.status.clone() } else { s.reasons.join("; ") };
            return Err(format!("signal {}: {why}", s.signal_id));
        }
    }
    if let Some(i) = flow.issues.iter().find(|i| i.code == "loop" || i.code == "invalid-cable") {
        return Err(i.text.clone());
    }
    let mut feeds = BTreeMap::new();
    for (antenna, res) in &flow.antennas {
        let entries: Vec<(&str, &crate::flow::AntennaEntry)> = res.ports.iter().flat_map(|(p, list)| list.iter().map(move |e| (p.as_str(), e))).collect();
        if entries.is_empty() {
            continue;
        }
        if entries.iter().any(|(_, e)| e.input_dbm.is_none()) {
            return Err(format!("{antenna}: receives this carrier from a path that is not evaluated"));
        }
        if entries.iter().map(|(p, _)| *p).collect::<HashSet<_>>().len() > 1 {
            return Err(format!("{antenna}: the carrier arrives on several RF ports (multi-port prediction is not supported)"));
        }
        let fallback = default_sector.get(antenna).cloned().unwrap_or(Value::Null);
        let sector_of = |e: &crate::flow::AntennaEntry| {
            let s = &flow.signals[e.sig].sector_id;
            if crate::js::truthy(Some(s)) {
                s.clone()
            } else {
                fallback.clone()
            }
        };
        let sectors: HashSet<String> = entries.iter().map(|(_, e)| sector_of(e).to_string()).collect();
        if sectors.len() > 1 {
            return Err(format!("{antenna}: several cells of this carrier arrive at one antenna"));
        }
        let power = if entries.len() == 1 {
            entries[0].1.input_dbm.unwrap()
        } else {
            let sig = |e: &crate::flow::AntennaEntry| &flow.signals[e.sig];
            let branches: HashSet<String> = entries
                .iter()
                .map(|(_, e)| match &sig(e).branch {
                    Value::Null => String::new(),
                    Value::String(b) => b.clone(),
                    other => other.to_string(),
                })
                .collect();
            let units: HashSet<String> = entries
                .iter()
                .map(|(_, e)| {
                    let s = sig(e);
                    if crate::js::truthy(Some(&s.radio_unit_id)) {
                        format!("u:{}", s.radio_unit_id)
                    } else {
                        format!("s:{}", s.signal_id)
                    }
                })
                .collect();
            let allowed = entries.iter().all(|(_, e)| sig(e).same_cell.as_str() == Some("incoherent"));
            if branches.len() > 1 || units.len() < entries.len() || !allowed {
                return Err(format!("{antenna}: same-cell signals of unknown phase relation are not combined"));
            }
            crate::js::mw_to_dbm(entries.iter().map(|(_, e)| crate::js::dbm_to_mw(e.input_dbm.unwrap())).sum())
        };
        let first = entries[0].1;
        feeds.insert(antenna.clone(), Feed { power_dbm: power, gain_dbi: first.gain, sector: sector_of(first) });
    }
    Ok(feeds)
}
