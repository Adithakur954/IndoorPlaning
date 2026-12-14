//! Port-aware RF signal propagation over a directed port graph: the algorithm
//! of contracts/rf-signal-flow/README.md, step for step the same as
//! src/infra/cellular/engine/signalFlow.js and worker/cellular_worker/signal_flow.py
//! (same order of evaluation, same refusals, same issue texts). The shared golden
//! fixtures and the cross-engine tests keep the three equal within 1e-6 dB.
//!
//! Units: dBm, dB, dBi, MHz, m, W. Independent signals are combined only as a
//! linear (mW) composite; one signal never merges with itself.

use crate::contract::{Cable, Component, Contract, Port, Transfer};
use crate::js::{composite_dbm, fmt_num, jnum, to_fixed2, watts_to_dbm};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::rc::Rc;

pub const ENGINE_NAME: &str = "port-rf-signal-flow";
pub const ENGINE_VERSION: &str = "1.0.0";
pub const CONTRACT_VERSION: u32 = 1;
/// Cross-engine and fixture tolerance on every power and loss, in dB.
pub const TOLERANCE_DB: f64 = 1e-6;

pub fn engine() -> Value {
    json!({ "name": ENGINE_NAME, "version": ENGINE_VERSION, "contract": CONTRACT_VERSION })
}

fn rank(status: &str) -> Option<u8> {
    match status {
        "evaluated" => Some(0),
        "inactive" => Some(1),
        "unevaluated" => Some(2),
        "unsupported" => Some(3),
        "invalid" => Some(4),
        _ => None,
    }
}

fn in_range(f: f64, lo: Option<f64>, hi: Option<f64>) -> bool {
    lo.is_none_or(|lo| f >= lo) && hi.is_none_or(|hi| f <= hi)
}

// ---------------------------------------------------------------- steps and states

#[derive(Debug)]
pub enum StepKind {
    Source { component: String, radio_unit: Value, port: String },
    Component { ctype: String, component: String, input: String, output: String, basis: Value },
    Cable { cable: String, from_c: String, from_p: String, to_c: String, to_p: String, length: Option<Value>, freq: f64 },
    Connectors { cable: String, connectors: f64 },
    Extra { cable: String },
}

#[derive(Debug)]
pub struct Step {
    pub kind: StepKind,
    pub loss_db: f64,
    pub power_after: Option<f64>,
    pub prev: Option<Rc<Step>>,
}

impl Step {
    fn json(&self) -> Value {
        let mut o = match &self.kind {
            StepKind::Source { component, radio_unit, port } => {
                json!({ "kind": "source", "componentId": component, "radioUnitId": radio_unit, "portId": port })
            }
            StepKind::Component { ctype, component, input, output, basis } => {
                json!({ "kind": ctype, "componentId": component, "inputPort": input, "outputPort": output, "basis": basis })
            }
            StepKind::Cable { cable, from_c, from_p, to_c, to_p, length, freq } => json!({
                "kind": "cable", "cableId": cable, "fromComponentId": from_c, "fromPortId": from_p,
                "toComponentId": to_c, "toPortId": to_p, "lengthM": length, "freqMHz": freq
            }),
            StepKind::Connectors { cable, connectors } => json!({ "kind": "connectors", "cableId": cable, "connectors": connectors }),
            StepKind::Extra { cable } => json!({ "kind": "extra", "cableId": cable }),
        };
        o["lossDb"] = jnum(Some(self.loss_db));
        o["powerAfterDbm"] = jnum(self.power_after);
        o
    }
}

/// Walk a state's steps back to the source: the ordered loss chain.
pub fn chain_json(step: &Option<Rc<Step>>) -> Value {
    let mut out = Vec::new();
    let mut s = step.clone();
    while let Some(x) = s {
        out.push(x.json());
        s = x.prev.clone();
    }
    out.reverse();
    Value::Array(out)
}

#[derive(Clone, Debug)]
pub struct State {
    pub sig: usize,
    pub freq: f64,
    pub power: Option<f64>,
    pub loss: f64,
    pub step: Option<Rc<Step>>,
}

fn advance(s: &State, kind: StepKind, loss_db: f64) -> State {
    let power = s.power.map(|p| p - loss_db);
    State {
        sig: s.sig,
        freq: s.freq,
        power,
        loss: s.loss + loss_db,
        step: Some(Rc::new(Step { kind, loss_db, power_after: power, prev: s.step.clone() })),
    }
}

// ---------------------------------------------------------------- results

#[derive(Clone, Debug)]
pub struct Block {
    pub component: Option<String>,
    pub port: Option<String>,
    pub cable: Option<String>,
    pub code: String,
    pub reason: String,
}

#[derive(Debug)]
pub struct Signal {
    pub signal_id: String,
    pub carrier_id: String,
    pub operator: Value,
    pub technology: Value,
    pub band: Value,
    pub dl_freq: Value,
    pub ul_freq: Value,
    pub bandwidth: Value,
    pub prediction_supported: bool,
    pub sector_id: Value,
    pub branch: Value,
    pub bts_id: String,
    pub radio_unit_id: Value,
    pub port_id: String,
    pub port_ids: Vec<String>,
    pub origin: Value,
    pub configured_dbm: Option<f64>,
    pub allocated_dbm: Option<f64>,
    pub same_cell: Value,
    pub status: String,
    pub reasons: Vec<String>,
    pub blocked: Vec<Block>,
    pub antenna_ports: u32,
}

#[derive(Debug)]
pub struct Issue {
    pub level: &'static str,
    pub code: String,
    pub text: String,
    pub extra: Vec<(&'static str, Value)>,
}

#[derive(Debug)]
pub struct AntennaEntry {
    pub sig: usize,
    pub freq: f64,
    pub input_dbm: Option<f64>,
    pub path_loss: f64,
    pub gain: Option<f64>,
    pub step: Option<Rc<Step>>,
}

#[derive(Debug, Default)]
pub struct AntennaResult {
    /// (port id, entries) in port order
    pub ports: Vec<(String, Vec<AntennaEntry>)>,
    pub connected: bool,
    pub state: &'static str,
}

#[derive(Debug, Default)]
pub struct ComponentResult {
    pub ctype: Value,
    pub transfers: Vec<Value>,
    pub blocked: Vec<Value>,
    pub inactive: Vec<Value>,
    pub composite_in: Option<f64>,
    pub composite_out: Option<f64>,
    pub rating_warnings: Vec<String>,
}

#[derive(Debug)]
pub struct CableSignal {
    pub sig: usize,
    pub freq: f64,
    pub input: Option<f64>,
    pub cable_db: f64,
    pub connectors_db: f64,
    pub extra_db: f64,
    pub output: Option<f64>,
}

#[derive(Debug)]
pub struct CableResult {
    pub from: Value,
    pub to: Value,
    pub length: Option<Value>,
    pub estimated: bool,
    pub signals: BTreeMap<String, CableSignal>,
    pub composite_in: Option<f64>,
    pub composite_out: Option<f64>,
}

#[derive(Debug)]
pub struct PortResult {
    pub component: String,
    pub port: String,
    pub direction: String,
    pub signals: Vec<(usize, Option<f64>)>,
    pub composite: Option<f64>,
}

#[derive(Debug)]
pub struct Flow {
    pub carrier_ids: Vec<String>,
    /// sorted by signal id
    pub signals: Vec<Signal>,
    pub ports: HashMap<String, PortResult>,
    pub components: HashMap<String, ComponentResult>,
    pub cables: HashMap<String, CableResult>,
    pub antennas: BTreeMap<String, AntennaResult>,
    pub issues: Vec<Issue>,
}

// ---------------------------------------------------------------- the engine

struct Run<'a> {
    signals: Vec<Signal>,
    sig_at: HashMap<String, usize>,
    issues: Vec<Issue>,
    comp: HashMap<String, ComponentResult>,
    types: HashMap<&'a str, &'a str>,
    port_states: HashMap<(usize, String), BTreeMap<String, State>>,
    poisoned: HashMap<(usize, String), HashSet<String>>,
    ports: HashMap<String, PortResult>,
}

impl<'a> Run<'a> {
    fn issue(&mut self, level: &'static str, code: &str, text: String, extra: Vec<(&'static str, Value)>) {
        self.issues.push(Issue { level, code: code.into(), text, extra });
    }

    // the worst state wins; a disabled branch ("inactive") is resolved at the end
    fn escalate(&mut self, sig: usize, status: &str, reason: &str, block: Option<Block>) {
        let s = &mut self.signals[sig];
        if status != "inactive" {
            if let (Some(a), Some(b)) = (rank(status), rank(&s.status)) {
                if a > b {
                    s.status = status.into();
                }
            }
        }
        if !reason.is_empty() && !s.reasons.iter().any(|r| r == reason) {
            s.reasons.push(reason.into());
        }
        if let Some(b) = block {
            s.blocked.push(b);
        }
    }

    fn comp_result(&mut self, id: &str) -> &mut ComponentResult {
        let ctype = self.types.get(id).map(|t| Value::String((*t).into())).unwrap_or(Value::Null);
        self.comp.entry(id.to_string()).or_insert_with(|| ComponentResult { ctype, ..Default::default() })
    }

    fn sid(&self, s: &State) -> String {
        self.signals[s.sig].signal_id.clone()
    }

    fn cid(&self, s: &State) -> String {
        self.signals[s.sig].carrier_id.clone()
    }

    fn deliver(&mut self, comp_idx: usize, comp_id: &str, port_id: &str, state: State) {
        let key = (comp_idx, port_id.to_string());
        let sid = self.sid(&state);
        if self.poisoned.get(&key).is_some_and(|p| p.contains(&sid)) {
            return;
        }
        let bucket = self.port_states.entry(key.clone()).or_default();
        if bucket.contains_key(&sid) {
            // the same signal through two paths: coherent recombination needs phase data
            bucket.remove(&sid);
            self.poisoned.entry(key).or_default().insert(sid.clone());
            let reason = format!("reaches {comp_id} {port_id} through more than one path; coherent recombination of one signal is not calculated");
            let block = Block { component: Some(comp_id.into()), port: Some(port_id.into()), cable: None, code: "coherent-recombination".into(), reason: reason.clone() };
            self.escalate(state.sig, "unsupported", &reason, Some(block));
            let cid = self.cid(&state);
            self.issue("error", "coherent-recombination", format!("signal {sid} {reason}"), vec![("signalId", json!(sid)), ("carrierId", json!(cid)), ("componentId", json!(comp_id))]);
            return;
        }
        bucket.insert(sid, state);
    }

    fn block(&mut self, s: &State, comp_id: &str, port_id: &str, code: &str, reason: String) {
        let status = match code {
            "inactive" => "inactive",
            "out-of-band" | "no-loss-data" => "invalid",
            _ => "unsupported",
        };
        let b = Block { component: Some(comp_id.into()), port: Some(port_id.into()), cable: None, code: code.into(), reason: reason.clone() };
        self.escalate(s.sig, status, &reason, Some(b));
        let sid = self.sid(s);
        let entry = json!({ "signalId": sid, "portId": port_id, "code": code, "reason": reason });
        let r = self.comp_result(comp_id);
        if code == "inactive" {
            r.inactive.push(entry);
        } else {
            r.blocked.push(entry);
            let cid = self.cid(s);
            self.issue("error", code, format!("signal {sid} at {comp_id} {port_id}: {reason}"), vec![("signalId", json!(sid)), ("carrierId", json!(cid)), ("componentId", json!(comp_id))]);
        }
    }

    fn record_port(&mut self, comp_id: &str, p: &Port, states: &BTreeMap<String, State>) -> Vec<State> {
        let list: Vec<State> = states.values().cloned().collect();
        let composite = composite_dbm(list.iter().map(|s| s.power));
        self.ports.insert(
            format!("{comp_id}|{}", p.id),
            PortResult { component: comp_id.into(), port: p.id.clone(), direction: p.direction.clone(), signals: list.iter().map(|s| (s.sig, s.power)).collect(), composite },
        );
        if let (Some(w), Some(c)) = (p.max_power_w, composite) {
            if w > 0.0 && c > watts_to_dbm(w) + TOLERANCE_DB {
                let text = format!("{comp_id} {}: composite {} dBm is above the port rating of {} W", p.id, to_fixed2(c), fmt_num(w));
                self.comp_result(comp_id).rating_warnings.push(text.clone());
                self.issue("warning", "power-rating", text, vec![("componentId", json!(comp_id)), ("portId", json!(p.id))]);
            }
        }
        list
    }
}

/// `Number(cable.lengthM)` as the JavaScript engine reads it (null is 0, absent is NaN).
fn js_length(v: &Option<Value>) -> f64 {
    let Some(v) = v else { return f64::NAN };
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                0.0
            } else {
                t.parse().unwrap_or(f64::NAN)
            }
        }
        _ => f64::NAN,
    }
}

/// Propagate every signal through the port graph. `carrier_ids`: evaluate only
/// these carriers (a single-carrier calculation).
pub fn evaluate(input: &Contract, carrier_ids: Option<&[String]>) -> Flow {
    let want: Option<BTreeSet<&str>> = carrier_ids.map(|ids| ids.iter().map(String::as_str).collect());
    let mut carriers: HashMap<&str, &crate::contract::Carrier> = HashMap::new();
    let mut carrier_order: Vec<&str> = Vec::new();
    for c in &input.carriers {
        if carriers.insert(c.id.as_str(), c).is_none() {
            carrier_order.push(c.id.as_str());
        }
    }

    // ---------- components and ports
    let comps: &[Rc<Component>] = &input.components;
    let at: HashMap<&str, usize> = comps.iter().enumerate().map(|(i, c)| (c.id.as_str(), i)).collect();
    let port_of = |c: &Option<String>, p: &Option<String>| -> Option<(usize, &Port)> {
        let i = *at.get(c.as_deref()?)?;
        comps[i].port(p.as_deref()?).map(|x| (i, x))
    };

    let mut run = Run {
        signals: Vec::new(),
        sig_at: HashMap::new(),
        issues: Vec::new(),
        comp: HashMap::new(),
        types: comps.iter().map(|c| (c.id.as_str(), c.ctype.as_str())).collect(),
        port_states: HashMap::new(),
        poisoned: HashMap::new(),
        ports: HashMap::new(),
    };

    // ---------- cables
    let mut sorted_cables: Vec<&Rc<Cable>> = input.cables.iter().collect();
    sorted_cables.sort_by(|a, b| a.id.cmp(&b.id));
    let mut cables_from: HashMap<(usize, String), Vec<&Rc<Cable>>> = HashMap::new();
    let mut succ: HashMap<usize, BTreeSet<&str>> = HashMap::new();
    let mut indeg: HashMap<&str, usize> = comps.iter().map(|c| (c.id.as_str(), 0)).collect();
    let mut cables: Vec<&Rc<Cable>> = Vec::new();
    for cable in sorted_cables {
        let a = port_of(&cable.from.component, &cable.from.port);
        let b = port_of(&cable.to.component, &cable.to.port);
        let ok = match (a, b) {
            (Some((ia, pa)), Some((ib, pb))) => pa.is_out() && pb.is_in() && ia != ib,
            _ => false,
        };
        if !ok {
            run.issue("error", "invalid-cable", format!("cable {}: its endpoints are not an output port and an input port of two components", cable.id), vec![("cableId", json!(cable.id))]);
            continue;
        }
        let (ia, pa) = a.unwrap();
        let (ib, _) = b.unwrap();
        cables.push(cable);
        cables_from.entry((ia, pa.id.clone())).or_default().push(cable);
        let next = succ.entry(ia).or_default();
        if next.insert(comps[ib].id.as_str()) {
            *indeg.get_mut(comps[ib].id.as_str()).unwrap() += 1;
        }
    }

    // ---------- deterministic topological order (Kahn, ties by id); the rest is a loop
    let mut order: Vec<usize> = Vec::new();
    let mut ready: Vec<&str> = indeg.iter().filter(|(_, n)| **n == 0).map(|(id, _)| *id).collect();
    ready.sort();
    let mut remaining = indeg.clone();
    while !ready.is_empty() {
        let id = ready.remove(0);
        let i = at[id];
        order.push(i);
        if let Some(next) = succ.get(&i) {
            for to in next.iter() {
                let n = remaining.get_mut(to).unwrap();
                *n -= 1;
                if *n == 0 {
                    let pos = ready.iter().position(|x| *x > *to).unwrap_or(ready.len());
                    ready.insert(pos, to);
                }
            }
        }
    }
    let ordered: HashSet<usize> = order.iter().copied().collect();
    let mut looped: Vec<&str> = comps.iter().enumerate().filter(|(i, _)| !ordered.contains(i)).map(|(_, c)| c.id.as_str()).collect();
    looped.sort();
    looped.dedup();
    if !looped.is_empty() {
        run.issue("error", "loop", format!("the cables form a directed loop through {}: those components are not evaluated", looped.join(", ")), vec![("componentIds", json!(looped))]);
    }
    let looped: HashSet<&str> = looped.into_iter().collect();

    // ---------- inject the sources. One signal may enter at several ports (a
    // legacy BTS sends the same cell on every output): those copies are one
    // signal, so their reconvergence is detected as coherent recombination.
    let mut sources: Vec<&crate::contract::Source> = input.sources.iter().collect();
    sources.sort_by(|a, b| (&a.signal_id, &a.bts_id, &a.port_id).cmp(&(&b.signal_id, &b.bts_id, &b.port_id)));
    let valid_freq = |c: Option<&&crate::contract::Carrier>| c.and_then(|c| c.dl_freq).filter(|f| *f > 0.0);
    for src in sources {
        if want.as_ref().is_some_and(|w| !w.contains(src.carrier_id.as_str())) {
            continue;
        }
        let carrier = carriers.get(src.carrier_id.as_str());
        if let Some(&i) = run.sig_at.get(&src.signal_id) {
            let Some(freq) = valid_freq(carrier) else { continue };
            run.signals[i].port_ids.push(src.port_id.clone());
            inject(&mut run, comps, &at, i, src, freq);
            continue;
        }
        let sig = Signal {
            signal_id: src.signal_id.clone(),
            carrier_id: src.carrier_id.clone(),
            operator: carrier.map(|c| c.operator.clone()).unwrap_or(Value::Null),
            technology: carrier.map(|c| c.technology.clone()).unwrap_or(Value::Null),
            band: carrier.map(|c| c.band.clone()).unwrap_or(Value::Null),
            dl_freq: carrier.map(|c| c.dl_freq_raw.clone()).unwrap_or(Value::Null),
            ul_freq: carrier.map(|c| c.ul_freq.clone()).unwrap_or(Value::Null),
            bandwidth: carrier.map(|c| c.bandwidth.clone()).unwrap_or(Value::Null),
            prediction_supported: carrier.is_some_and(|c| c.prediction_supported),
            sector_id: src.sector_id.clone(),
            branch: src.branch.clone(),
            bts_id: src.bts_id.clone(),
            radio_unit_id: src.radio_unit_id.clone(),
            port_id: src.port_id.clone(),
            port_ids: vec![src.port_id.clone()],
            origin: src.origin.clone(),
            configured_dbm: src.configured_dbm,
            allocated_dbm: src.allocated_dbm,
            same_cell: src.same_cell.clone(),
            status: if src.status == "ok" { "evaluated".into() } else { src.status.clone() },
            reasons: src.reasons.clone(),
            blocked: vec![],
            antenna_ports: 0,
        };
        let i = run.signals.len();
        run.sig_at.insert(sig.signal_id.clone(), i);
        run.signals.push(sig);
        if carrier.is_none() {
            run.escalate(i, "invalid", &format!("carrier {} is not defined", src.carrier_id), None);
            continue;
        }
        let Some(freq) = valid_freq(carrier) else {
            run.escalate(i, "invalid", "the carrier has no valid downlink frequency", None);
            continue;
        };
        inject(&mut run, comps, &at, i, src, freq);
    }

    fn inject(run: &mut Run, comps: &[Rc<Component>], at: &HashMap<&str, usize>, i: usize, src: &crate::contract::Source, freq: f64) {
        let status = run.signals[i].status.clone();
        if status == "inactive" || status == "invalid" {
            return;
        }
        let ci = at.get(src.bts_id.as_str()).copied();
        let p = ci.and_then(|ci| comps[ci].port(&src.port_id));
        let Some(p) = p.filter(|p| p.is_out()) else {
            run.escalate(i, "invalid", &format!("source port {} does not exist on {}", src.port_id, src.bts_id), None);
            return;
        };
        if !p.enabled {
            let reason = format!("source port {} is disabled", src.port_id);
            let b = Block { component: Some(src.bts_id.clone()), port: Some(src.port_id.clone()), cable: None, code: "inactive".into(), reason: reason.clone() };
            run.escalate(i, "inactive", &reason, Some(b));
            return;
        }
        if !in_range(freq, p.from_mhz, p.to_mhz) {
            run.escalate(i, "invalid", &format!("{} MHz is outside source port {} ({}-{} MHz)", fmt_num(freq), src.port_id, p.from_text, p.to_text), None);
            return;
        }
        let sig = &run.signals[i];
        let evaluated = sig.status == "evaluated" && sig.allocated_dbm.is_some();
        if !evaluated && sig.status == "evaluated" {
            run.escalate(i, "unevaluated", "no allocated output power", None);
        }
        let power = if evaluated { run.signals[i].allocated_dbm } else { None };
        let step = Step {
            kind: StepKind::Source { component: src.bts_id.clone(), radio_unit: run.signals[i].radio_unit_id.clone(), port: src.port_id.clone() },
            loss_db: 0.0,
            power_after: power,
            prev: None,
        };
        let state = State { sig: i, freq, power, loss: 0.0, step: Some(Rc::new(step)) };
        run.deliver(ci.unwrap(), &src.bts_id, &src.port_id, state);
    }

    // ---------- evaluate in topological order
    let mut cable_results: HashMap<String, CableResult> = HashMap::new();
    let mut antennas: BTreeMap<String, AntennaResult> = BTreeMap::new();
    for &ci in &order {
        let c = &comps[ci];
        let id = c.id.as_str();
        let ins: Vec<&Port> = c.ports.iter().filter(|p| p.is_in()).collect();
        let outs: Vec<&Port> = c.ports.iter().filter(|p| p.is_out()).collect();
        let fed: Vec<(&Port, BTreeMap<String, State>)> = ins
            .iter()
            .filter_map(|p| run.port_states.get(&(ci, p.id.clone())).filter(|s| !s.is_empty()).map(|s| (*p, s.clone())))
            .collect();
        let in_lists: Vec<(&Port, Vec<State>)> = fed.iter().map(|(p, states)| (*p, run.record_port(id, p, states))).collect();
        let composite_in = composite_dbm(in_lists.iter().flat_map(|(_, l)| l.iter().map(|s| s.power)));
        run.comp_result(id).composite_in = composite_in;
        if let (Some(w), Some(x)) = (c.max_power_w, composite_in) {
            if w > 0.0 && x > watts_to_dbm(w) + TOLERANCE_DB {
                let text = format!("{id}: composite input {} dBm is above the rating of {} W", to_fixed2(x), fmt_num(w));
                run.comp_result(id).rating_warnings.push(text.clone());
                run.issue("warning", "power-rating", text, vec![("componentId", json!(id))]);
            }
        }

        if c.ctype == "antenna" {
            let mut ports = Vec::new();
            for (p, list) in &in_lists {
                let mut entries = Vec::new();
                for s in list {
                    if !p.enabled {
                        run.block(s, id, &p.id, "inactive", format!("antenna port {} is disabled", p.id));
                        continue;
                    }
                    if !in_range(s.freq, p.from_mhz, p.to_mhz) {
                        run.block(s, id, &p.id, "out-of-band", format!("{} MHz is outside antenna port {} ({}-{} MHz)", fmt_num(s.freq), p.id, p.from_text, p.to_text));
                        continue;
                    }
                    let cid = run.cid(s);
                    let gain = c.gain_dbi.get(&cid).copied().flatten();
                    if gain.is_none() {
                        run.issue("warning", "missing-gain", format!("{id}: no antenna gain at {} MHz: EIRP not calculated", fmt_num(s.freq)), vec![("componentId", json!(id)), ("carrierId", json!(cid))]);
                    }
                    run.signals[s.sig].antenna_ports += 1;
                    entries.push(AntennaEntry { sig: s.sig, freq: s.freq, input_dbm: s.power, path_loss: s.loss, gain, step: s.step.clone() });
                }
                ports.push((p.id.clone(), entries));
            }
            antennas.insert(id.to_string(), AntennaResult { ports, connected: false, state: "" });
            continue;
        }

        // output states of this component
        let mut out_states: Vec<(String, BTreeMap<String, State>)> = outs.iter().map(|p| (p.id.clone(), BTreeMap::new())).collect();
        let bucket_at = |v: &Vec<(String, BTreeMap<String, State>)>, port: &str| v.iter().position(|(p, _)| p == port);
        if c.ctype == "bts" {
            for (k, p) in outs.iter().enumerate() {
                if let Some(states) = run.port_states.get(&(ci, p.id.clone())) {
                    for (sid, s) in states {
                        out_states[k].1.insert(sid.clone(), s.clone());
                    }
                }
            }
        } else if !fed.is_empty() {
            let mut active: Vec<(&Port, &Vec<State>)> = Vec::new();
            for (p, list) in &in_lists {
                if !p.enabled {
                    for s in list {
                        run.block(s, id, &p.id, "inactive", format!("input port {} is disabled", p.id));
                    }
                } else {
                    active.push((p, list));
                }
            }
            match &c.transfer {
                Transfer::Unsupported { reason } => {
                    let reason = reason.clone().unwrap_or_else(|| "the equipment has no supported transfer model".into());
                    for (p, list) in &active {
                        for s in list.iter() {
                            run.block(s, id, &p.id, "unsupported-equipment", reason.clone());
                        }
                    }
                }
                Transfer::Matrix { multi_input, .. } if active.len() > 1 && !multi_input => {
                    let reason = format!("{} inputs carry signals and the equipment has no multi-input transfer data", active.len());
                    for (p, list) in &active {
                        for s in list.iter() {
                            run.block(s, id, &p.id, "unsupported-multi-input", reason.clone());
                        }
                    }
                }
                Transfer::Matrix { from_mhz, to_mhz, from_text, to_text, paths, .. } => {
                    for (p, list) in &active {
                        let mine: Vec<_> = paths.iter().filter(|x| x.input == p.id).collect();
                        for s in list.iter() {
                            let f = s.freq;
                            if !in_range(f, p.from_mhz, p.to_mhz) || !in_range(f, *from_mhz, *to_mhz) {
                                let lo = if p.from_mhz.is_some() { p.from_text.clone() } else { from_text.clone() };
                                let hi = if p.to_mhz.is_some() { p.to_text.clone() } else { to_text.clone() };
                                run.block(s, id, &p.id, "out-of-band", format!("{} MHz is outside the passband ({lo}-{hi} MHz)", fmt_num(f)));
                                continue;
                            }
                            if mine.is_empty() {
                                run.block(s, id, &p.id, "no-transfer-path", format!("no transfer data from port {}", p.id));
                                continue;
                            }
                            let mut usable: Vec<_> = mine.iter().filter(|x| in_range(f, x.from_mhz, x.to_mhz)).copied().collect();
                            if usable.is_empty() {
                                run.block(s, id, &p.id, "out-of-band", format!("{} MHz is outside every passband of port {}", fmt_num(f), p.id));
                                continue;
                            }
                            usable.sort_by(|a, b| a.output.cmp(&b.output));
                            for path in usable {
                                let loss = match path.loss.at(f) {
                                    Ok(l) if l >= 0.0 => l,
                                    Ok(_) => {
                                        run.block(s, id, &p.id, "no-loss-data", format!("{} → {}: invalid loss", p.id, path.output));
                                        continue;
                                    }
                                    Err(e) => {
                                        run.block(s, id, &p.id, "no-loss-data", format!("{} → {}: {e}", p.id, path.output));
                                        continue;
                                    }
                                };
                                let kind = StepKind::Component { ctype: c.ctype.clone(), component: id.into(), input: p.id.clone(), output: path.output.clone(), basis: path.basis.clone() };
                                let out = advance(s, kind, loss);
                                let (sid, cid) = (run.sid(s), run.cid(s));
                                run.comp_result(id).transfers.push(json!({
                                    "signalId": sid, "carrierId": cid, "inputPort": p.id, "outputPort": path.output,
                                    "inputDbm": jnum(s.power), "lossDb": loss, "outputDbm": jnum(out.power), "basis": path.basis
                                }));
                                let Some(k) = bucket_at(&out_states, &path.output) else {
                                    run.block(s, id, &p.id, "invalid-transfer", format!("transfer path to unknown port {}", path.output));
                                    continue;
                                };
                                let key = (ci, path.output.clone());
                                if out_states[k].1.contains_key(&sid) {
                                    out_states[k].1.remove(&sid);
                                    let reason = format!("reaches {id} {} from more than one input; coherent recombination of one signal is not calculated", path.output);
                                    let b = Block { component: Some(id.into()), port: Some(path.output.clone()), cable: None, code: "coherent-recombination".into(), reason: reason.clone() };
                                    run.escalate(s.sig, "unsupported", &reason, Some(b));
                                    run.issue("error", "coherent-recombination", format!("signal {sid} {reason}"), vec![("signalId", json!(sid)), ("carrierId", json!(cid)), ("componentId", json!(id))]);
                                    run.poisoned.entry(key).or_default().insert(sid);
                                    continue;
                                }
                                if run.poisoned.get(&key).is_some_and(|x| x.contains(&sid)) {
                                    continue;
                                }
                                out_states[k].1.insert(sid, out);
                            }
                        }
                    }
                }
            }
        }

        // outputs onto their cables
        let mut out_all: Vec<Option<f64>> = Vec::new();
        for (k, p) in outs.iter().enumerate() {
            if out_states[k].1.is_empty() {
                continue;
            }
            let states = std::mem::take(&mut out_states[k].1);
            let list = run.record_port(id, p, &states);
            out_all.extend(list.iter().map(|s| s.power));
            if !p.enabled && c.ctype != "bts" {
                for s in &list {
                    run.block(s, id, &p.id, "inactive", format!("output port {} is disabled", p.id));
                }
                continue;
            }
            let Some(from_here) = cables_from.get(&(ci, p.id.clone())) else { continue };
            for cable in from_here.clone() {
                let res = cable_results.entry(cable.id.clone()).or_insert_with(|| CableResult {
                    from: cable.from_raw.clone(),
                    to: cable.to_raw.clone(),
                    length: cable.length_raw.clone(),
                    estimated: cable.estimated,
                    signals: BTreeMap::new(),
                    composite_in: None,
                    composite_out: None,
                });
                let length = js_length(&cable.length_raw);
                let mut outgoing = Vec::new();
                let mut errors = Vec::new();
                for s in &list {
                    let per100 = cable.loss.at(s.freq);
                    if per100.is_err() || !(length >= 0.0) {
                        errors.push((s.clone(), per100.err().unwrap_or_else(|| "invalid length".into())));
                        continue;
                    }
                    let per100 = per100.unwrap();
                    let cable_db = per100 * length / 100.0;
                    let connectors_db = cable.connectors * cable.connector_loss_db;
                    let extra_db = cable.extra_loss_db;
                    let (to_c, to_p) = (cable.to.component.clone().unwrap_or_default(), cable.to.port.clone().unwrap_or_default());
                    let kind = StepKind::Cable {
                        cable: cable.id.clone(),
                        from_c: cable.from.component.clone().unwrap_or_default(),
                        from_p: cable.from.port.clone().unwrap_or_default(),
                        to_c,
                        to_p,
                        length: cable.length_raw.clone(),
                        freq: s.freq,
                    };
                    let mut st = advance(s, kind, cable_db);
                    if connectors_db != 0.0 && !connectors_db.is_nan() {
                        st = advance(&st, StepKind::Connectors { cable: cable.id.clone(), connectors: cable.connectors }, connectors_db);
                    }
                    if extra_db != 0.0 && !extra_db.is_nan() {
                        st = advance(&st, StepKind::Extra { cable: cable.id.clone() }, extra_db);
                    }
                    let sid = run.signals[s.sig].signal_id.clone();
                    res.signals.insert(sid, CableSignal { sig: s.sig, freq: s.freq, input: s.power, cable_db, connectors_db, extra_db, output: st.power });
                    outgoing.push(st);
                }
                res.composite_in = composite_dbm(res.signals.values().map(|x| x.input));
                res.composite_out = composite_dbm(res.signals.values().map(|x| x.output));
                let composite_in = res.composite_in;
                // errors are reported in signal order, like the reference engines
                for (s, error) in errors {
                    let reason = format!("cable {}: {error}", cable.id);
                    let b = Block { component: None, port: None, cable: Some(cable.id.clone()), code: "no-loss-data".into(), reason: reason.clone() };
                    run.escalate(s.sig, "invalid", &reason, Some(b));
                    let (sid, cid) = (run.sid(&s), run.cid(&s));
                    run.issue("error", "no-loss-data", format!("signal {sid}: {reason}"), vec![("signalId", json!(sid)), ("carrierId", json!(cid)), ("cableId", json!(cable.id))]);
                }
                if let (Some(w), Some(x)) = (cable.max_power_w, composite_in) {
                    if w > 0.0 && x > watts_to_dbm(w) + TOLERANCE_DB {
                        run.issue("warning", "power-rating", format!("cable {}: composite {} dBm is above its rating of {} W", cable.id, to_fixed2(x), fmt_num(w)), vec![("cableId", json!(cable.id))]);
                    }
                }
                let to_i = at[cable.to.component.as_deref().unwrap()];
                let to_p = cable.to.port.clone().unwrap();
                let to_id = comps[to_i].id.clone();
                for st in outgoing {
                    run.deliver(to_i, &to_id, &to_p, st);
                }
            }
        }
        run.comp_result(id).composite_out = composite_dbm(out_all);
    }

    // ---------- signal summary
    let mut signals = std::mem::take(&mut run.signals);
    for s in signals.iter_mut() {
        if s.status == "evaluated" && s.antenna_ports == 0 {
            if s.blocked.iter().any(|b| b.code == "inactive") {
                s.status = "inactive".into();
            } else if s.blocked.is_empty() {
                s.reasons.push("reaches no antenna".into());
            }
        }
    }
    let mut by_id: Vec<usize> = (0..signals.len()).collect();
    by_id.sort_by(|a, b| signals[*a].signal_id.cmp(&signals[*b].signal_id));
    for &i in &by_id {
        let s = &signals[i];
        if s.status == "unevaluated" {
            let why = if s.reasons.is_empty() { "not evaluated".to_string() } else { s.reasons.join("; ") };
            run.issue("error", "unevaluated-signal", format!("signal {}: {why}", s.signal_id), vec![("signalId", json!(s.signal_id)), ("carrierId", json!(s.carrier_id))]);
        } else if s.status == "invalid" && s.blocked.is_empty() {
            run.issue("error", "invalid-signal", format!("signal {}: {}", s.signal_id, s.reasons.join("; ")), vec![("signalId", json!(s.signal_id)), ("carrierId", json!(s.carrier_id))]);
        }
    }

    // antenna states
    let cabled_to: HashSet<&str> = cables.iter().filter_map(|c| c.to.component.as_deref()).collect();
    let blocked_at: HashSet<&str> = signals.iter().flat_map(|s| s.blocked.iter().filter(|b| b.code != "inactive").filter_map(|b| b.component.as_deref())).collect();
    for c in comps.iter().filter(|c| c.ctype == "antenna") {
        let res = antennas.entry(c.id.clone()).or_default();
        let entries: Vec<&AntennaEntry> = res.ports.iter().flat_map(|(_, e)| e.iter()).collect();
        let connected = cabled_to.contains(c.id.as_str());
        res.connected = connected;
        res.state = if looped.contains(c.id.as_str()) {
            "invalid"
        } else if blocked_at.contains(c.id.as_str()) {
            "unsupported"
        } else if entries.iter().any(|e| e.input_dbm.is_some()) {
            "evaluated"
        } else if !entries.is_empty() {
            "fed"
        } else if connected {
            "connected"
        } else {
            "standalone"
        };
    }

    // the signals in id order; states keep pointing at the right one
    let mut remap = vec![0usize; signals.len()];
    for (new, &old) in by_id.iter().enumerate() {
        remap[old] = new;
    }
    let mut slots: Vec<Option<Signal>> = signals.into_iter().map(Some).collect();
    let signals: Vec<Signal> = by_id.iter().map(|&i| slots[i].take().unwrap()).collect();
    for a in antennas.values_mut() {
        for (_, list) in a.ports.iter_mut() {
            for e in list.iter_mut() {
                e.sig = remap[e.sig];
            }
        }
    }
    for r in cable_results.values_mut() {
        for x in r.signals.values_mut() {
            x.sig = remap[x.sig];
        }
    }
    for p in run.ports.values_mut() {
        for x in p.signals.iter_mut() {
            x.0 = remap[x.0];
        }
    }

    let carrier_ids: Vec<String> = match &want {
        Some(w) => w.iter().map(|s| s.to_string()).collect(),
        None => {
            let mut ids: Vec<String> = carrier_order.iter().map(|s| s.to_string()).collect();
            ids.sort();
            ids
        }
    };
    Flow { carrier_ids, signals, ports: run.ports, components: run.comp, cables: cable_results, antennas, issues: run.issues }
}

// ---------------------------------------------------------------- JSON output

fn block_json(b: &Block) -> Value {
    let mut o = Map::new();
    if let Some(c) = &b.cable {
        o.insert("cableId".into(), json!(c));
    } else {
        o.insert("componentId".into(), json!(b.component));
        o.insert("portId".into(), json!(b.port));
    }
    o.insert("code".into(), json!(b.code));
    o.insert("reason".into(), json!(b.reason));
    Value::Object(o)
}

impl Flow {
    /// The result in the contract's output shape (the same keys as the other engines).
    pub fn to_json(&self) -> Value {
        let sig = |i: usize| &self.signals[i];
        let signals: Vec<Value> = self
            .signals
            .iter()
            .map(|s| {
                json!({
                    "signalId": s.signal_id, "carrierId": s.carrier_id, "operator": s.operator, "technology": s.technology,
                    "band": s.band, "dlFreqMHz": s.dl_freq, "ulFreqMHz": s.ul_freq, "bandwidthMHz": s.bandwidth,
                    "predictionSupported": s.prediction_supported, "sectorId": s.sector_id, "branch": s.branch,
                    "btsId": s.bts_id, "radioUnitId": s.radio_unit_id, "portId": s.port_id, "portIds": s.port_ids,
                    "origin": s.origin, "configuredPowerDbm": jnum(s.configured_dbm), "allocatedPowerDbm": jnum(s.allocated_dbm),
                    "sameCellCombining": s.same_cell, "status": s.status, "reasons": s.reasons,
                    "blocked": s.blocked.iter().map(block_json).collect::<Vec<_>>(), "antennaPorts": s.antenna_ports
                })
            })
            .collect();
        let ports: Map<String, Value> = self
            .ports
            .iter()
            .map(|(k, p)| {
                let list: Vec<Value> = p.signals.iter().map(|(i, power)| json!({ "signalId": sig(*i).signal_id, "carrierId": sig(*i).carrier_id, "powerDbm": jnum(*power) })).collect();
                (
                    k.clone(),
                    json!({ "componentId": p.component, "portId": p.port, "direction": p.direction, "signals": list,
                            "compositeDbm": jnum(p.composite), "incomplete": p.signals.iter().any(|(_, x)| x.is_none()) }),
                )
            })
            .collect();
        let components: Map<String, Value> = self
            .components
            .iter()
            .map(|(id, r)| {
                (
                    id.clone(),
                    json!({ "componentId": id, "type": r.ctype, "transfers": r.transfers, "blocked": r.blocked, "inactive": r.inactive,
                            "compositeInDbm": jnum(r.composite_in), "compositeOutDbm": jnum(r.composite_out), "ratingWarnings": r.rating_warnings }),
                )
            })
            .collect();
        let cables: Map<String, Value> = self
            .cables
            .iter()
            .map(|(id, r)| {
                let list: Map<String, Value> = r
                    .signals
                    .iter()
                    .map(|(sid, x)| {
                        (
                            sid.clone(),
                            json!({ "signalId": sid, "carrierId": sig(x.sig).carrier_id, "freqMHz": x.freq, "inputDbm": jnum(x.input),
                                    "cableDb": x.cable_db, "connectorsDb": x.connectors_db, "extraDb": x.extra_db,
                                    "totalDb": x.cable_db + x.connectors_db + x.extra_db, "outputDbm": jnum(x.output) }),
                        )
                    })
                    .collect();
                (
                    id.clone(),
                    json!({ "cableId": id, "from": r.from, "to": r.to, "lengthM": r.length, "estimated": r.estimated, "signals": list,
                            "compositeInDbm": jnum(r.composite_in), "compositeOutDbm": jnum(r.composite_out) }),
                )
            })
            .collect();
        let antennas: Map<String, Value> = self
            .antennas
            .iter()
            .map(|(id, a)| {
                let ports: Map<String, Value> = a
                    .ports
                    .iter()
                    .map(|(pid, list)| {
                        let entries: Vec<Value> = list
                            .iter()
                            .map(|e| {
                                let s = sig(e.sig);
                                json!({
                                    "signalId": s.signal_id, "carrierId": s.carrier_id, "operator": s.operator, "sectorId": s.sector_id,
                                    "branch": s.branch, "freqMHz": e.freq, "btsId": s.bts_id, "radioUnitId": s.radio_unit_id,
                                    "sourcePortId": s.port_id, "origin": s.origin, "sourcePowerDbm": jnum(s.allocated_dbm),
                                    "inputDbm": jnum(e.input_dbm), "pathLossDb": e.path_loss, "gainDbi": jnum(e.gain),
                                    "eirpDbm": jnum(match (e.input_dbm, e.gain) { (Some(p), Some(g)) => Some(p + g), _ => None }),
                                    "evaluated": e.input_dbm.is_some(), "chain": chain_json(&e.step)
                                })
                            })
                            .collect();
                        (pid.clone(), Value::Array(entries))
                    })
                    .collect();
                (id.clone(), json!({ "componentId": id, "ports": ports, "connected": a.connected, "state": a.state }))
            })
            .collect();
        let issues: Vec<Value> = self
            .issues
            .iter()
            .map(|i| {
                let mut o = Map::new();
                o.insert("level".into(), json!(i.level));
                o.insert("code".into(), json!(i.code));
                o.insert("text".into(), json!(i.text));
                for (k, v) in &i.extra {
                    o.insert((*k).into(), v.clone());
                }
                Value::Object(o)
            })
            .collect();
        json!({
            "engine": engine(),
            "units": { "power": "dBm", "loss": "dB", "gain": "dBi", "frequency": "MHz", "length": "m", "rating": "W" },
            "carrierIds": self.carrier_ids,
            "signals": signals, "ports": ports, "components": components, "cables": cables, "antennas": antennas, "issues": issues
        })
    }
}
