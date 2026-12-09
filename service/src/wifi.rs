//! Rust Wi-Fi engineering primitives.
//!
//! The first migrated primitive is the deterministic Ethernet/PoE link check.
//! Its JSON contract mirrors `src/infra/wifi/ethernet.js`; routing and topology
//! will be migrated behind the same service boundary in later parity-checked
//! steps.
use serde::{Deserialize, Serialize};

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
}
