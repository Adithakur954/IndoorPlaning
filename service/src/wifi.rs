//! Rust Wi-Fi engineering primitives.
//!
//! The first migrated primitive is the deterministic Ethernet/PoE link check.
//! Its JSON contract mirrors `src/infra/wifi/ethernet.js`; routing and topology
//! will be migrated behind the same service boundary in later parity-checked
//! steps.
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::BinaryHeap;

const COPPER_TEMP_COEFFICIENT: f64 = 0.00393;

#[derive(Debug, Deserialize)]
pub struct EthernetRequest {
    pub channel_m: f64,
    pub resistance_per_100m: f64,
    pub pairs: f64,
    pub temp_c: Option<f64>,
    pub pd_power_w: f64,
    pub pse_voltage_v: f64,
    pub pd_min_voltage_v: f64,
    pub pse_power_w: f64,
}

#[derive(Debug, Serialize)]
pub struct EthernetResult {
    pub loop_ohm: f64,
    pub ok: bool,
    pub reason: String,
    pub current_a: Option<f64>,
    pub pd_voltage_v: Option<f64>,
    pub cable_loss_w: Option<f64>,
    pub pse_power_needed_w: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct LinkLengthRequest {
    pub centreline_m: f64,
    pub ap_loop_m: f64,
    pub rack_loop_m: f64,
    pub slack_fraction: f64,
    pub patch_cord_m: f64,
    pub estimated: bool,
    pub extra_m: Option<f64>,
    pub installed_length_m: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct LinkLengthResult {
    pub permanent_link_m: f64,
    pub calculated_m: f64,
    pub channel_m: f64,
    pub extra_m: f64,
    pub fixed_m: f64,
    pub slack_m: f64,
    pub basis: String,
}

#[derive(Debug, Deserialize)]
pub struct RouteMetricsRequest {
    pub points: Vec<RoutePoint>,
}

#[derive(Debug, Deserialize)]
pub struct RoutePoint { pub x: f64, pub y: f64, pub z: f64 }

#[derive(Debug, Serialize)]
pub struct RouteMetricsResult { pub centreline_m: f64, pub horizontal_m: f64, pub bends: u32 }

#[derive(Debug, Deserialize)]
pub struct GridRouteRequest {
    pub nx: usize, pub nz: usize, pub cell_m: f64,
    pub allowed: Vec<bool>,
    pub cross_right: Vec<u8>, pub cross_down: Vec<u8>,
    pub tray_right: Vec<u8>, pub tray_down: Vec<u8>,
    pub start: usize, pub target: usize,
    pub cross_penalty_m: Option<f64>, pub permit_penalty_m: Option<f64>,
    pub tray_factor: Option<f64>, pub turn_penalty_m: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct GridRouteResult { pub cells: Vec<usize>, pub edges: Vec<String>, pub horizontal_m: f64, pub crossings: u32, pub permitted_crossings: u32, pub penetrations: u32, pub on_tray_m: f64 }

#[derive(Clone, Copy)]
struct QueueState { cost: f64, state: usize }
impl Eq for QueueState {}
impl PartialEq for QueueState { fn eq(&self, other: &Self) -> bool { self.cost == other.cost && self.state == other.state } }
impl Ord for QueueState { fn cmp(&self, other: &Self) -> Ordering { other.cost.partial_cmp(&self.cost).unwrap_or(Ordering::Equal).then_with(|| other.state.cmp(&self.state)) } }
impl PartialOrd for QueueState { fn partial_cmp(&self, other: &Self) -> Option<Ordering> { Some(self.cmp(other)) } }

pub fn grid_route(req: &GridRouteRequest) -> Result<GridRouteResult, String> {
    if req.nx == 0 || req.nz == 0 || req.cell_m <= 0.0 || !req.cell_m.is_finite() { return Err("routing grid dimensions and cell size must be positive".into()); }
    let n = req.nx.checked_mul(req.nz).ok_or("routing grid is too large")?;
    if req.allowed.len() != n || req.cross_right.len() != n || req.cross_down.len() != n || req.tray_right.len() != n || req.tray_down.len() != n { return Err("routing arrays do not match grid dimensions".into()); }
    if req.start >= n || req.target >= n || !req.allowed[req.start] || !req.allowed[req.target] { return Err("route endpoint is outside the permitted footprint".into()); }
    let cross_penalty = req.cross_penalty_m.unwrap_or(10.0); let permit_penalty = req.permit_penalty_m.unwrap_or(2.0); let tray_factor = req.tray_factor.unwrap_or(0.5); let turn_penalty = req.turn_penalty_m.unwrap_or(0.0);
    let mut dist = vec![f64::INFINITY; n * 4]; let mut prev = vec![usize::MAX; n * 4]; let mut heap = BinaryHeap::new();
    for d in 0..4 { dist[req.start * 4 + d] = 0.0; heap.push(QueueState { cost: 0.0, state: req.start * 4 + d }); }
    while let Some(QueueState { cost, state }) = heap.pop() {
        if cost > dist[state] { continue; }
        let cell = state / 4; let heading = state % 4; let ix = cell % req.nx; let iz = cell / req.nx;
        for dir in 0..4 {
            let other = match dir { 0 if ix + 1 < req.nx => Some(cell + 1), 1 if ix > 0 => Some(cell - 1), 2 if iz + 1 < req.nz => Some(cell + req.nx), 3 if iz > 0 => Some(cell - req.nx), _ => None };
            let Some(other) = other else { continue };
            if !req.allowed[other] { continue; }
            let (cross, tray) = match dir { 0 => (req.cross_right[cell], req.tray_right[cell]), 1 => (req.cross_right[cell - 1], req.tray_right[cell - 1]), 2 => (req.cross_down[cell], req.tray_down[cell]), _ => (req.cross_down[cell - req.nx], req.tray_down[cell - req.nx]) };
            if cross == 3 { continue; }
            let extra = if cross == 1 { cross_penalty } else if cross == 2 || cross == 4 { permit_penalty } else { 0.0 };
            let factor = if tray > 0 { tray_factor.min(1.0) } else { 1.0 };
            let turn = if dir != heading && cost > 0.0 { turn_penalty * (1.0 + 4.0 / (1.0 + cost)) } else { 0.0 };
            let next = other * 4 + dir; let next_cost = cost + req.cell_m * factor + extra + turn;
            if next_cost < dist[next] { dist[next] = next_cost; prev[next] = state; heap.push(QueueState { cost: next_cost, state: next }); }
        }
    }
    let mut best = None; for d in 0..4 { let s = req.target * 4 + d; if best.map_or(true, |b: usize| dist[s] < dist[b]) { best = Some(s); } }
    let mut state = best.unwrap(); if !dist[state].is_finite() { return Err("no permitted route between the endpoints".into()); }
    let mut cells = vec![state / 4]; let mut edges = Vec::new(); let mut crossings = 0; let mut permitted = 0; let mut penetrations = 0; let mut tray_edges = 0;
    while prev[state] != usize::MAX { let before = prev[state]; let a = before / 4; let b = state / 4; let lo = a.min(b); let dir = state % 4; let (cross, tray) = if b == a + 1 { (req.cross_right[lo], req.tray_right[lo]) } else if b + req.nx == a { (req.cross_down[lo], req.tray_down[lo]) } else if a == b + 1 { (req.cross_right[lo], req.tray_right[lo]) } else { (req.cross_down[lo], req.tray_down[lo]) }; edges.push(format!("{}-{}", lo, lo + if (a as isize - b as isize).unsigned_abs() == 1 { 1 } else { req.nx })); if cross == 1 { crossings += 1 } else if cross == 2 { permitted += 1 } else if cross == 4 { penetrations += 1 } if tray > 0 { tray_edges += 1; } cells.push(a); state = before; let _ = dir; }
    cells.reverse(); edges.reverse(); let horizontal_m = edges.len() as f64 * req.cell_m; Ok(GridRouteResult { cells, edges, horizontal_m, crossings, permitted_crossings: permitted, penetrations, on_tray_m: tray_edges as f64 * req.cell_m })
}

pub fn route_metrics(req: &RouteMetricsRequest) -> Result<RouteMetricsResult, String> {
    if req.points.iter().any(|p| !p.x.is_finite() || !p.y.is_finite() || !p.z.is_finite()) {
        return Err("route points must contain finite coordinates".into());
    }
    let mut centre = 0.0;
    let mut horizontal = 0.0;
    for pair in req.points.windows(2) {
        let a = &pair[0]; let b = &pair[1];
        centre += ((b.x-a.x).powi(2) + (b.y-a.y).powi(2) + (b.z-a.z).powi(2)).sqrt();
        horizontal += ((b.x-a.x).powi(2) + (b.z-a.z).powi(2)).sqrt();
    }
    let mut bends = 0;
    for triple in req.points.windows(3) {
        let a = &triple[0]; let b = &triple[1]; let c = &triple[2];
        let u = (b.x-a.x, b.y-a.y, b.z-a.z); let v = (c.x-b.x, c.y-b.y, c.z-b.z);
        let cross = ((u.1*v.2-u.2*v.1).powi(2) + (u.2*v.0-u.0*v.2).powi(2) + (u.0*v.1-u.1*v.0).powi(2)).sqrt();
        let dot = u.0*v.0 + u.1*v.1 + u.2*v.2;
        if cross > 1e-9 || dot < 0.0 { bends += 1; }
    }
    Ok(RouteMetricsResult { centreline_m: centre, horizontal_m: horizontal, bends })
}

pub fn link_lengths(req: &LinkLengthRequest) -> Result<LinkLengthResult, String> {
    if !req.centreline_m.is_finite() || req.centreline_m < 0.0
        || !req.ap_loop_m.is_finite() || req.ap_loop_m < 0.0
        || !req.rack_loop_m.is_finite() || req.rack_loop_m < 0.0
        || !req.slack_fraction.is_finite() || req.slack_fraction < 0.0
        || !req.patch_cord_m.is_finite() || req.patch_cord_m < 0.0
    { return Err("link lengths and slack must be finite non-negative values".into()); }
    let extra = req.extra_m.unwrap_or(0.0).max(0.0);
    let fixed = req.ap_loop_m + req.rack_loop_m;
    let calculated = (req.centreline_m + fixed + extra) * (1.0 + req.slack_fraction);
    let installed = req.installed_length_m.filter(|v| v.is_finite() && *v > 0.0);
    let permanent = installed.unwrap_or(calculated);
    Ok(LinkLengthResult {
        permanent_link_m: permanent,
        calculated_m: calculated,
        channel_m: permanent + 2.0 * req.patch_cord_m,
        extra_m: extra,
        fixed_m: fixed,
        slack_m: if installed.is_some() { 0.0 } else { calculated - (req.centreline_m + fixed + extra) },
        basis: if installed.is_some() { "installed".into() } else if req.estimated { "estimated".into() } else { "route".into() },
    })
}

pub fn evaluate(req: &EthernetRequest) -> Result<EthernetResult, String> {
    if !req.channel_m.is_finite() || req.channel_m < 0.0
        || !req.resistance_per_100m.is_finite() || req.resistance_per_100m < 0.0
        || !req.pairs.is_finite() || req.pairs <= 0.0
    {
        return Err("channel, resistance and pairs must be finite positive values".into());
    }
    let temp = req.temp_c.unwrap_or(20.0);
    let conductor = req.resistance_per_100m * req.channel_m / 100.0;
    let hot = conductor * (1.0 + COPPER_TEMP_COEFFICIENT * (temp - 20.0));
    let loop_ohm = 2.0 * hot / req.pairs;
    let discriminant = req.pse_voltage_v * req.pse_voltage_v - 4.0 * loop_ohm * req.pd_power_w;
    if discriminant < 0.0 {
        return Ok(EthernetResult { loop_ohm, ok: false, reason: "the cable resistance is too high to deliver this power at all".into(), current_a: None, pd_voltage_v: None, cable_loss_w: None, pse_power_needed_w: None });
    }
    let current = if loop_ohm == 0.0 { req.pd_power_w / req.pse_voltage_v } else { (req.pse_voltage_v - discriminant.sqrt()) / (2.0 * loop_ohm) };
    if current <= 0.0 || !current.is_finite() { return Err("PoE current is not physically valid".into()); }
    let pd_voltage = req.pd_power_w / current;
    let loss = current * current * loop_ohm;
    let pse_needed = req.pd_power_w + loss;
    let mut reasons = Vec::new();
    if pd_voltage < req.pd_min_voltage_v { reasons.push(format!("the AP would receive {:.1} V, below its {:.1} V minimum", pd_voltage, req.pd_min_voltage_v)); }
    if pse_needed > req.pse_power_w { reasons.push(format!("the port would need {:.1} W, above the {:.1} W it supplies", pse_needed, req.pse_power_w)); }
    Ok(EthernetResult { loop_ohm, ok: reasons.is_empty(), reason: reasons.join("; "), current_a: Some(current), pd_voltage_v: Some(pd_voltage), cable_loss_w: Some(loss), pse_power_needed_w: Some(pse_needed) })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn zero_length_matches_reference_shape() {
        let out = evaluate(&EthernetRequest { channel_m: 0.0, resistance_per_100m: 9.38, pairs: 2.0, temp_c: Some(20.0), pd_power_w: 25.5, pse_voltage_v: 50.0, pd_min_voltage_v: 42.5, pse_power_w: 30.0 }).unwrap();
        assert!(out.ok);
        assert!((out.loop_ohm - 0.0).abs() < 1e-12);
        assert!((out.pd_voltage_v.unwrap() - 50.0).abs() < 1e-9);
    }

    #[test]
    fn link_length_matches_reference_formula_and_measured_override() {
        let req = LinkLengthRequest { centreline_m: 80.0, ap_loop_m: 1.0, rack_loop_m: 2.0, slack_fraction: 0.05, patch_cord_m: 1.0, estimated: false, extra_m: Some(2.0), installed_length_m: None };
        let out = link_lengths(&req).unwrap();
        assert!((out.permanent_link_m - 89.25).abs() < 1e-9);
        assert!((out.channel_m - 91.25).abs() < 1e-9);
        let measured = link_lengths(&LinkLengthRequest { installed_length_m: Some(87.0), ..req }).unwrap();
        assert_eq!(measured.basis, "installed");
        assert_eq!(measured.permanent_link_m, 87.0);
        assert_eq!(measured.slack_m, 0.0);
    }

    #[test]
    fn route_metrics_counts_3d_length_and_turns() {
        let out = route_metrics(&RouteMetricsRequest { points: vec![RoutePoint{x:0.0,y:0.0,z:0.0}, RoutePoint{x:3.0,y:0.0,z:0.0}, RoutePoint{x:3.0,y:4.0,z:0.0}] }).unwrap();
        assert_eq!(out.centreline_m, 7.0);
        assert_eq!(out.horizontal_m, 3.0);
        assert_eq!(out.bends, 1);
    }

    #[test]
    fn grid_router_finds_shortest_permitted_path() {
        let out = grid_route(&GridRouteRequest { nx: 3, nz: 1, cell_m: 1.0, allowed: vec![true; 3], cross_right: vec![0; 3], cross_down: vec![0; 3], tray_right: vec![0; 3], tray_down: vec![0; 3], start: 0, target: 2, cross_penalty_m: None, permit_penalty_m: None, tray_factor: None, turn_penalty_m: None }).unwrap();
        assert_eq!(out.cells, vec![0, 1, 2]);
        assert_eq!(out.horizontal_m, 2.0);
    }
}
