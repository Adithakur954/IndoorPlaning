//! The rf-signal-flow contract, version 1 (contracts/rf-signal-flow/README.md),
//! parsed once into typed values. Components and cables are shared (`Rc`), so
//! the optimiser builds a changed network by replacing only what a change
//! touches.

use crate::js::{finite, num_or_zero, text, truthy};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::rc::Rc;

#[derive(Clone, Debug)]
pub struct Carrier {
    pub id: String,
    pub operator: Value,
    pub technology: Value,
    pub band: Value,
    pub dl_freq_raw: Value,
    pub dl_freq: Option<f64>,
    pub ul_freq: Value,
    pub bandwidth: Value,
    pub prediction_supported: bool,
}

#[derive(Clone, Debug)]
pub struct Source {
    pub signal_id: String,
    pub carrier_id: String,
    pub sector_id: Value,
    pub branch: Value,
    pub bts_id: String,
    pub radio_unit_id: Value,
    pub port_id: String,
    pub origin: Value,
    pub configured_dbm: Option<f64>,
    pub allocated_dbm: Option<f64>,
    pub status: String,
    pub reasons: Vec<String>,
    pub same_cell: Value,
}

#[derive(Clone, Debug)]
pub struct Port {
    pub id: String,
    pub direction: String,
    pub enabled: bool,
    pub from_mhz: Option<f64>,
    pub to_mhz: Option<f64>,
    /// the bounds as JavaScript prints them in a message (`${p.fromMHz}`)
    pub from_text: String,
    pub to_text: String,
    pub max_power_w: Option<f64>,
}

impl Port {
    pub fn is_in(&self) -> bool {
        self.direction == "in" || self.direction == "bidirectional"
    }
    pub fn is_out(&self) -> bool {
        self.direction == "out" || self.direction == "bidirectional"
    }
}

/// A loss: one value, a datasheet table `[(freqMHz, loss)]`, or nothing.
#[derive(Clone, Debug)]
pub enum Loss {
    Value(f64),
    Table(Vec<(f64, f64)>),
    Missing,
}

impl Loss {
    pub fn parse(v: Option<&Value>) -> Loss {
        if let Some(x) = finite(v) {
            return Loss::Value(x);
        }
        match v {
            Some(Value::Array(rows)) if !rows.is_empty() => {
                let mut t: Vec<(f64, f64)> = rows
                    .iter()
                    .map(|r| (finite(r.get("freqMHz")).unwrap_or(f64::NAN), finite(r.get("loss")).unwrap_or(f64::NAN)))
                    .collect();
                t.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
                Loss::Table(t)
            }
            _ => Loss::Missing,
        }
    }

    /// Loss at a frequency, linear in log(frequency); refuses to extrapolate.
    pub fn at(&self, f: f64) -> Result<f64, String> {
        match self {
            Loss::Value(x) => Ok(*x),
            Loss::Missing => Err("no loss data".into()),
            Loss::Table(rows) => {
                let lo = rows[0].0;
                let hi = rows[rows.len() - 1].0;
                if !(f >= lo && f <= hi) {
                    return Err(format!(
                        "no loss data at {} MHz (table covers {}-{} MHz)",
                        crate::js::fmt_num(f),
                        crate::js::fmt_num(lo),
                        crate::js::fmt_num(hi)
                    ));
                }
                for w in rows.windows(2) {
                    let (a, b) = (w[0], w[1]);
                    if f >= a.0 && f <= b.0 {
                        if b.0 == a.0 {
                            return Ok(a.1);
                        }
                        let t = (libm::log(f) - libm::log(a.0)) / (libm::log(b.0) - libm::log(a.0));
                        return Ok(a.1 + t * (b.1 - a.1));
                    }
                }
                Ok(rows[rows.len() - 1].1)
            }
        }
    }
}

#[derive(Clone, Debug)]
pub struct TransferPath {
    pub input: String,
    pub output: String,
    pub loss: Loss,
    pub from_mhz: Option<f64>,
    pub to_mhz: Option<f64>,
    pub basis: Value,
}

#[derive(Clone, Debug)]
pub enum Transfer {
    Matrix { multi_input: bool, from_mhz: Option<f64>, to_mhz: Option<f64>, from_text: String, to_text: String, paths: Vec<TransferPath> },
    Unsupported { reason: Option<String> },
}

#[derive(Clone, Debug)]
pub struct Component {
    pub id: String,
    pub ctype: String,
    pub max_power_w: Option<f64>,
    /// ports in declaration order (a repeated id keeps its first place, last value)
    pub ports: Vec<Port>,
    pub transfer: Transfer,
    pub gain_dbi: HashMap<String, Option<f64>>,
    /// the JSON it was parsed from, for field-level edits
    pub raw: Value,
}

impl Component {
    pub fn port(&self, id: &str) -> Option<&Port> {
        self.ports.iter().find(|p| p.id == id)
    }
}

#[derive(Clone, Debug)]
pub struct End {
    pub component: Option<String>,
    pub port: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Cable {
    pub id: String,
    pub from: End,
    pub to: End,
    pub from_raw: Value,
    pub to_raw: Value,
    /// absent when the contract has no lengthM (an invalid length, never 0)
    pub length_raw: Option<Value>,
    pub length_m: Option<f64>,
    pub estimated: bool,
    pub loss: Loss,
    pub connectors: f64,
    pub connector_loss_db: f64,
    pub extra_loss_db: f64,
    pub max_power_w: Option<f64>,
    pub raw: Value,
}

#[derive(Clone, Debug, Default)]
pub struct Contract {
    pub carriers: Vec<Carrier>,
    pub sources: Vec<Source>,
    pub components: Vec<Rc<Component>>,
    pub cables: Vec<Rc<Cable>>,
}

fn id_of(v: Option<&Value>) -> String {
    text(v)
}

fn opt_val(v: Option<&Value>) -> Value {
    v.cloned().unwrap_or(Value::Null)
}

pub fn parse_carrier(c: &Value) -> Carrier {
    Carrier {
        id: id_of(c.get("id")),
        operator: opt_val(c.get("operator")),
        technology: opt_val(c.get("technology")),
        band: opt_val(c.get("band")),
        dl_freq_raw: opt_val(c.get("dlFreqMHz")),
        dl_freq: finite(c.get("dlFreqMHz")),
        ul_freq: opt_val(c.get("ulFreqMHz")),
        bandwidth: opt_val(c.get("bandwidthMHz")),
        prediction_supported: truthy(c.get("predictionSupported")),
    }
}

pub fn parse_source(s: &Value) -> Source {
    Source {
        signal_id: id_of(s.get("signalId")),
        carrier_id: id_of(s.get("carrierId")),
        sector_id: opt_val(s.get("sectorId")),
        branch: opt_val(s.get("branch")),
        bts_id: id_of(s.get("btsId")),
        radio_unit_id: opt_val(s.get("radioUnitId")),
        port_id: id_of(s.get("portId")),
        origin: opt_val(s.get("origin")),
        configured_dbm: finite(s.get("configuredPowerDbm")),
        allocated_dbm: finite(s.get("allocatedPowerDbm")),
        status: match s.get("status") {
            Some(Value::String(x)) if !x.is_empty() => x.clone(),
            _ => "invalid".into(),
        },
        reasons: match s.get("reasons") {
            Some(Value::Array(a)) => a.iter().map(|r| text(Some(r))).collect(),
            _ => vec![],
        },
        same_cell: opt_val(s.get("sameCellCombining")),
    }
}

fn parse_port(p: &Value) -> Port {
    Port {
        id: id_of(p.get("id")),
        direction: match p.get("direction") {
            Some(Value::String(d)) => d.clone(),
            _ => String::new(),
        },
        enabled: truthy(p.get("enabled")),
        from_mhz: finite(p.get("fromMHz")),
        to_mhz: finite(p.get("toMHz")),
        from_text: text(p.get("fromMHz")),
        to_text: text(p.get("toMHz")),
        max_power_w: finite(p.get("maxPowerW")),
    }
}

fn parse_transfer(t: Option<&Value>) -> Transfer {
    let Some(t) = t.filter(|t| truthy(Some(t))) else {
        return Transfer::Unsupported { reason: Some("no transfer data".into()) };
    };
    if t.get("kind").and_then(Value::as_str) != Some("matrix") {
        let reason = t.get("reason").filter(|r| truthy(Some(r))).map(|r| text(Some(r)));
        return Transfer::Unsupported { reason };
    }
    let paths = match t.get("paths") {
        Some(Value::Array(a)) => a
            .iter()
            .map(|x| TransferPath {
                input: id_of(x.get("input")),
                output: id_of(x.get("output")),
                loss: Loss::parse(x.get("loss")),
                from_mhz: finite(x.get("fromMHz")),
                to_mhz: finite(x.get("toMHz")),
                basis: if truthy(x.get("basis")) { opt_val(x.get("basis")) } else { Value::Null },
            })
            .collect(),
        _ => vec![],
    };
    Transfer::Matrix {
        multi_input: truthy(t.get("multiInput")),
        from_mhz: finite(t.get("fromMHz")),
        to_mhz: finite(t.get("toMHz")),
        from_text: text(t.get("fromMHz")),
        to_text: text(t.get("toMHz")),
        paths,
    }
}

pub fn parse_component(c: &Value) -> Component {
    let mut ports: Vec<Port> = Vec::new();
    if let Some(Value::Array(a)) = c.get("ports") {
        for p in a.iter().map(parse_port) {
            match ports.iter_mut().find(|x| x.id == p.id) {
                Some(existing) => *existing = p,
                None => ports.push(p),
            }
        }
    }
    let mut gain_dbi = HashMap::new();
    if let Some(Value::Object(g)) = c.get("gainDbi") {
        for (k, v) in g {
            gain_dbi.insert(k.clone(), finite(Some(v)));
        }
    }
    Component {
        id: id_of(c.get("id")),
        ctype: match c.get("type") {
            Some(Value::String(t)) => t.clone(),
            _ => String::new(),
        },
        max_power_w: finite(c.get("maxPowerW")),
        ports,
        transfer: parse_transfer(c.get("transfer")),
        gain_dbi,
        raw: c.clone(),
    }
}

fn parse_end(v: Option<&Value>) -> End {
    match v {
        Some(Value::Object(o)) => End {
            component: o.get("componentId").filter(|x| !x.is_null()).map(|x| text(Some(x))),
            port: o.get("portId").filter(|x| !x.is_null()).map(|x| text(Some(x))),
        },
        _ => End { component: None, port: None },
    }
}

pub fn parse_cable(c: &Value) -> Cable {
    Cable {
        id: id_of(c.get("id")),
        from: parse_end(c.get("from")),
        to: parse_end(c.get("to")),
        from_raw: opt_val(c.get("from")),
        to_raw: opt_val(c.get("to")),
        length_raw: c.get("lengthM").cloned(),
        length_m: finite(c.get("lengthM")),
        estimated: truthy(c.get("estimated")),
        loss: Loss::parse(c.get("lossDbPer100m")),
        connectors: num_or_zero(c.get("connectors")),
        connector_loss_db: num_or_zero(c.get("connectorLossDb")),
        extra_loss_db: num_or_zero(c.get("extraLossDb")),
        max_power_w: finite(c.get("maxPowerW")),
        raw: c.clone(),
    }
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Array(a)) => a,
        _ => &[],
    }
}

impl Contract {
    pub fn parse(input: &Value) -> Contract {
        let mut components: Vec<Rc<Component>> = Vec::new();
        let mut at: HashMap<String, usize> = HashMap::new();
        for c in list(input, "components").iter().map(parse_component) {
            // a repeated id keeps its first place and its last value (a JavaScript Map)
            match at.get(&c.id) {
                Some(&i) => components[i] = Rc::new(c),
                None => {
                    at.insert(c.id.clone(), components.len());
                    components.push(Rc::new(c));
                }
            }
        }
        Contract {
            carriers: list(input, "carriers").iter().map(parse_carrier).collect(),
            sources: list(input, "sources").iter().map(parse_source).collect(),
            components,
            cables: list(input, "cables").iter().map(|c| Rc::new(parse_cable(c))).collect(),
        }
    }
}

// ---------------------------------------------------------------- edits

/// A field-level change to the network: components and cables added, or some of
/// their top-level fields set (null removes the field).
#[derive(Clone, Debug, Default)]
pub struct Edit {
    pub components: Vec<ItemEdit>,
    pub cables: Vec<ItemEdit>,
}

#[derive(Clone, Debug)]
pub enum ItemEdit {
    Add(Value),
    Set(String, Map<String, Value>),
}

impl Edit {
    pub fn parse(v: &Value) -> Result<Edit, String> {
        let items = |key: &str| -> Result<Vec<ItemEdit>, String> {
            list(v, key)
                .iter()
                .map(|e| {
                    if let Some(add) = e.get("add") {
                        return Ok(ItemEdit::Add(add.clone()));
                    }
                    match (e.get("id"), e.get("set")) {
                        (Some(id), Some(Value::Object(set))) => Ok(ItemEdit::Set(text(Some(id)), set.clone())),
                        _ => Err(format!("edit of {key}: each entry needs add, or id and set")),
                    }
                })
                .collect()
        };
        Ok(Edit { components: items("components")?, cables: items("cables")? })
    }
}

fn merge(raw: &mut Value, set: &Map<String, Value>) {
    if let Value::Object(o) = raw {
        for (k, v) in set {
            if v.is_null() {
                o.remove(k);
            } else {
                o.insert(k.clone(), v.clone());
            }
        }
    }
}

/// The network with several edits applied together. None when two of them set
/// one field of one item to different values, or edit an item that is missing.
pub fn apply_edits(base: &Contract, edits: &[&Edit]) -> Option<Contract> {
    let mut comp_sets: Vec<(String, Map<String, Value>)> = Vec::new();
    let mut cable_sets: Vec<(String, Map<String, Value>)> = Vec::new();
    let mut add_comps: Vec<&Value> = Vec::new();
    let mut add_cables: Vec<&Value> = Vec::new();
    fn collect<'a>(sets: &mut Vec<(String, Map<String, Value>)>, adds: &mut Vec<&'a Value>, items: &'a [ItemEdit]) -> bool {
        for it in items {
            match it {
                ItemEdit::Add(v) => adds.push(v),
                ItemEdit::Set(id, set) => {
                    let entry = match sets.iter_mut().position(|(x, _)| x == id) {
                        Some(i) => &mut sets[i].1,
                        None => {
                            sets.push((id.clone(), Map::new()));
                            &mut sets.last_mut().unwrap().1
                        }
                    };
                    for (k, v) in set {
                        if let Some(old) = entry.get(k) {
                            if old != v {
                                return false;
                            }
                        }
                        entry.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        true
    }
    for e in edits {
        if !collect(&mut comp_sets, &mut add_comps, &e.components) || !collect(&mut cable_sets, &mut add_cables, &e.cables) {
            return None;
        }
    }
    let mut out = base.clone();
    for (id, set) in &comp_sets {
        let i = out.components.iter().position(|c| &c.id == id)?;
        let mut raw = out.components[i].raw.clone();
        merge(&mut raw, set);
        out.components[i] = Rc::new(parse_component(&raw));
    }
    for (id, set) in &cable_sets {
        let i = out.cables.iter().position(|c| &c.id == id)?;
        let mut raw = out.cables[i].raw.clone();
        merge(&mut raw, set);
        out.cables[i] = Rc::new(parse_cable(&raw));
    }
    for v in add_comps {
        let c = parse_component(v);
        if out.components.iter().any(|x| x.id == c.id) {
            return None;
        }
        out.components.push(Rc::new(c));
    }
    for v in add_cables {
        let c = parse_cable(v);
        if out.cables.iter().any(|x| x.id == c.id) {
            return None;
        }
        out.cables.push(Rc::new(c));
    }
    Some(out)
}
