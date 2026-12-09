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
}
