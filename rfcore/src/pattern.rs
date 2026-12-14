//! Measured antenna patterns (Planet `.msi` files, the format antenna vendors
//! and iBwave publish).
//!
//! `patternParse` reads the files a user uploads for an antenna model and
//! returns, for each file, what the planner stores in the project:
//! - the file as read: name, frequency, gain (dBi; a dBd gain gets 2.15 dB) and
//!   the two cuts as `[angle, attenuation dB]` pairs, in the file's own
//!   convention (horizontal clockwise seen from above, 0 = boresight; vertical
//!   0 = horizon in front, 90 = straight down, 270 = straight up);
//! - `cuts`: the pattern the prediction worker uses — 360 azimuth values
//!   (counter-clockwise from boresight) and 181 zenith values (0 up, 90 the
//!   horizon, 180 down), linear between the listed angles;
//! - `summary`: beamwidths, front-to-back and the direction of the strongest
//!   signal, for the screens and the report;
//! - `warnings`: what the user should know but does not stop the file.
//!
//! The reading rules and the resampling are the planner's former JavaScript
//! ones (src/infra/cellular/antennaPattern.js `parseMsi`, `msiPattern`); the
//! parity test test/patternRustParity.test.js holds them equal.

use crate::js;
use serde_json::{json, Value};

const SIDE_LOBE_DB: f64 = 30.0;
const MAX_ATT_DB: f64 = 60.0;

/// JavaScript `Math.round(x * 100) / 100`.
fn round2(x: f64) -> f64 {
    let y = x * 100.0;
    let r = y.floor();
    (if y - r >= 0.5 { r + 1.0 } else { r }) / 100.0
}

/// JavaScript `Number(text)` for the plain decimal numbers a pattern file holds.
fn js_number(s: &str) -> f64 {
    let b = s.as_bytes();
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    let digits_start = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let mut digits = i - digits_start;
    if i < b.len() && b[i] == b'.' {
        i += 1;
        let f = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        digits += i - f;
    }
    if digits == 0 {
        return f64::NAN;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let e = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == e {
            return f64::NAN;
        }
    }
    if i != b.len() {
        return f64::NAN;
    }
    s.parse::<f64>().unwrap_or(f64::NAN)
}

#[derive(Debug, Clone)]
pub struct Msi {
    pub file: String,
    pub name: String,
    pub freq_mhz: f64,
    pub gain_dbi: f64,
    pub horizontal: Vec<(f64, f64)>,
    pub vertical: Vec<(f64, f64)>,
    /// angles each cut header announced
    pub declared: (usize, usize),
    /// other header lines (MAKE, COMMENT, POLARIZATION, ...), first of each
    pub info: Vec<(String, String)>,
}

impl Msi {
    fn info(&self, key: &str) -> Option<&str> {
        self.info.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }
}

/// `A-B MHz` ranges in a text (`1690-2700 MHz`, `_3300-6000MHz`), in order.
fn mhz_ranges(text: &str) -> Vec<(f64, f64)> {
    let b = text.as_bytes();
    let num = |mut i: usize| -> Option<(f64, usize)> {
        let s = i;
        while i < b.len() && (b[i].is_ascii_digit() || b[i] == b'.') {
            i += 1;
        }
        if i == s {
            return None;
        }
        text[s..i].parse::<f64>().ok().map(|v| (v, i))
    };
    let skip = |mut i: usize| {
        while i < b.len() && b[i] == b' ' {
            i += 1;
        }
        i
    };
    let mut out = vec![];
    let mut i = 0;
    while i < b.len() {
        let starts = b[i].is_ascii_digit() && (i == 0 || !(b[i - 1].is_ascii_digit() || b[i - 1] == b'.'));
        if starts {
            if let Some((a, j)) = num(i) {
                let j = skip(j);
                if j < b.len() && b[j] == b'-' {
                    if let Some((c, k)) = num(skip(j + 1)) {
                        let k = skip(k);
                        if text.get(k..k + 3).is_some_and(|u| u.eq_ignore_ascii_case("mhz")) && a >= 100.0 && c > a && c <= 100_000.0 {
                            out.push((a, c));
                        }
                        i = k.max(i + 1);
                        continue;
                    }
                }
                i = j.max(i + 1);
                continue;
            }
        }
        i += 1;
    }
    out
}

/// The band a file is made for, when it says so: its COMMENT (`band 1690-2700
/// MHz`), else its NAME, else the file name. Converted vendor files give one
/// pattern per band with the band's centre as FREQUENCY.
pub fn band_range(m: &Msi) -> Option<(f64, f64)> {
    let comment = m.info("COMMENT").unwrap_or("");
    let lower = comment.to_lowercase();
    if let Some(at) = lower.find("band ") {
        if let Some(r) = mhz_ranges(&comment[at..]).first() {
            return Some(*r);
        }
    }
    [comment, m.name.as_str(), m.file.as_str()].iter().find_map(|t| mhz_ranges(t).first().copied())
}

/// Reads one `.msi` file; the error texts are the planner's.
pub fn parse_msi(text: &str, file: &str) -> Result<Msi, String> {
    let mut out = Msi {
        file: file.to_string(),
        name: String::new(),
        freq_mhz: f64::NAN,
        gain_dbi: f64::NAN,
        horizontal: vec![],
        vertical: vec![],
        declared: (0, 0),
        info: vec![],
    };
    let mut horizontal_mode = true;
    let mut left: f64 = 0.0;
    for raw in text.split('\n') {
        let line = raw.trim_end_matches('\r').trim();
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split_whitespace().collect();
        if left > 0.0 {
            let a = js_number(parts[0]);
            let v = parts.get(1).map(|x| js_number(x)).unwrap_or(f64::NAN);
            if a.is_finite() && v.is_finite() {
                if horizontal_mode {
                    out.horizontal.push((a, v));
                } else {
                    out.vertical.push((a, v));
                }
            }
            left -= 1.0;
            continue;
        }
        let key = parts[0].to_uppercase();
        let rest = &parts[1..];
        match key.as_str() {
            "NAME" => out.name = rest.join(" "),
            "FREQUENCY" => out.freq_mhz = rest.first().map(|x| js_number(x)).unwrap_or(f64::NAN),
            "GAIN" => {
                let g = rest.first().map(|x| js_number(x)).unwrap_or(f64::NAN);
                let unit = rest.get(1).map(|x| x.to_lowercase()).unwrap_or_else(|| "dbi".into());
                out.gain_dbi = if unit == "dbd" { g + 2.15 } else { g };
            }
            "HORIZONTAL" | "VERTICAL" => {
                horizontal_mode = key == "HORIZONTAL";
                let n = rest.first().map(|x| js_number(x)).unwrap_or(f64::NAN);
                // JavaScript `Number(n) || 360`
                left = if n.is_nan() || n == 0.0 { 360.0 } else { n };
                let count = left.max(0.0).ceil() as usize;
                if horizontal_mode {
                    out.declared.0 = count;
                } else {
                    out.declared.1 = count;
                }
            }
            _ => {
                if !out.info.iter().any(|(k, _)| *k == key) {
                    out.info.push((key.clone(), rest.join(" ")));
                }
            }
        }
    }
    if !out.gain_dbi.is_finite() {
        return Err(format!("{file}: no GAIN line"));
    }
    if !(out.freq_mhz > 0.0) {
        return Err(format!("{file}: no FREQUENCY line"));
    }
    if out.horizontal.len() < 4 || out.vertical.len() < 4 {
        return Err(format!("{file}: the horizontal and vertical patterns are missing or incomplete"));
    }
    Ok(out)
}

/// Value of a cut at an angle (degrees), linear between the listed angles, wrapping at 360.
fn cut_at(points: &[(f64, f64)], angle: f64) -> f64 {
    let mut pts: Vec<(f64, f64)> = points.iter().map(|&(a, v)| (((a % 360.0) + 360.0) % 360.0, v)).collect();
    pts.sort_by(|p, q| p.0.partial_cmp(&q.0).unwrap_or(std::cmp::Ordering::Equal));
    let x = ((angle % 360.0) + 360.0) % 360.0;
    let lerp = |(a0, v0): (f64, f64), (a1, v1): (f64, f64), t: f64| {
        if a1 == a0 {
            v0
        } else {
            v0 + ((v1 - v0) * (t - a0)) / (a1 - a0)
        }
    };
    for i in 0..pts.len().saturating_sub(1) {
        if x >= pts[i].0 && x <= pts[i + 1].0 {
            return lerp(pts[i], pts[i + 1], x);
        }
    }
    let last = pts[pts.len() - 1];
    let first = (pts[0].0 + 360.0, pts[0].1);
    lerp(last, first, if x < pts[0].0 { x + 360.0 } else { x })
}

/// The worker pattern of a file: 360 azimuth values counter-clockwise from
/// boresight and 181 zenith values (0 up, 90 horizon, 180 down).
pub struct Cuts {
    pub gain_dbi: f64,
    pub h: Vec<f64>,
    pub v: Vec<f64>,
    pub max_att_db: f64,
    pub source: String,
}

pub fn cuts(msi: &Msi) -> Cuts {
    let h: Vec<f64> = (0..360).map(|phi| round2(cut_at(&msi.horizontal, ((360 - phi) % 360) as f64))).collect();
    // zenith 0 (up) = vertical 270, zenith 90 = vertical 0 (horizon), zenith 180 (down) = vertical 90
    let v: Vec<f64> = (0..=180).map(|t| round2(cut_at(&msi.vertical, ((t + 270) % 360) as f64))).collect();
    let mut m = SIDE_LOBE_DB;
    for x in h.iter().chain(v.iter()) {
        if *x > m {
            m = *x;
        }
    }
    Cuts {
        gain_dbi: msi.gain_dbi,
        max_att_db: m.min(MAX_ATT_DB),
        source: format!("pattern file {} ({} MHz)", msi.file, js::fmt_num(msi.freq_mhz)),
        h,
        v,
    }
}

/// Width (degrees) of the lobe around `peak` whose values stay within 3 dB of
/// it, on a cut sampled every degree; `circular` cuts wrap at 360.
fn beamwidth(values: &[f64], peak: usize, circular: bool) -> f64 {
    let n = values.len();
    let limit = values[peak] + 3.0;
    if circular && values.iter().all(|x| *x <= limit) {
        return 360.0;
    }
    // first sample past the edge on each side, with the -3 dB crossing interpolated
    let edge = |step: i64| -> f64 {
        let mut prev = peak as i64;
        for k in 1..n as i64 {
            let i = prev + step;
            let idx = if circular {
                i.rem_euclid(n as i64)
            } else if i < 0 || i >= n as i64 {
                return (k - 1) as f64;
            } else {
                i
            };
            let (a, b) = (values[prev.rem_euclid(n as i64) as usize], values[idx as usize]);
            if b > limit {
                let frac = if b == a { 0.0 } else { (limit - a) / (b - a) };
                return (k - 1) as f64 + frac;
            }
            prev = i;
        }
        (n - 1) as f64
    };
    let w = edge(1) + edge(-1);
    (w * 10.0).round() / 10.0
}

fn argmin_near(values: &[f64], prefer: usize) -> usize {
    let mut best = prefer;
    for (i, x) in values.iter().enumerate() {
        let b = values[best];
        let closer = (i as i64 - prefer as i64).abs() < (best as i64 - prefer as i64).abs();
        if *x < b || (*x == b && closer) {
            best = i;
        }
    }
    best
}

/// The middle of the run of equal smallest values that holds `i` (a flat top
/// of a few degrees after rounding to 0.01 dB), on a cut that does not wrap.
fn middle_of_flat(values: &[f64], i: usize) -> usize {
    let (mut l, mut r) = (i, i);
    while l > 0 && values[l - 1] == values[i] {
        l -= 1;
    }
    while r + 1 < values.len() && values[r + 1] == values[i] {
        r += 1;
    }
    (l + r) / 2
}

pub fn summary(c: &Cuts) -> Value {
    let hp = argmin_near(&c.h, 0);
    let vp = middle_of_flat(&c.v, argmin_near(&c.v, 90));
    let hb = beamwidth(&c.h, hp, true);
    let vb = beamwidth(&c.v, vp, false);
    let r1 = |x: f64| (x * 10.0).round() / 10.0;
    json!({
        "omni": hb >= 360.0,
        "hBeamwidthDeg": hb,
        "vBeamwidthDeg": vb,
        "frontToBackDb": r1(c.h[180] - c.h[0]),
        // positive: the strongest signal is below the horizon (a ceiling antenna)
        "peakBelowHorizonDeg": vp as f64 - 90.0,
        "horizonLossDb": r1(c.v[90] - c.v[vp]),
        "nadirLossDb": r1(c.v[180] - c.v[vp]),
    })
}

fn pairs(p: &[(f64, f64)]) -> Value {
    Value::Array(p.iter().map(|&(a, v)| json!([a, v])).collect())
}

fn warnings(m: &Msi) -> Vec<String> {
    let mut w = vec![];
    for (label, pts, declared) in [("horizontal", &m.horizontal, m.declared.0), ("vertical", &m.vertical, m.declared.1)] {
        if pts.len() < declared {
            w.push(format!("{}: the {label} cut announces {declared} angles but {} could be read", m.file, pts.len()));
        }
        let lo = pts.iter().map(|p| p.1).fold(f64::INFINITY, f64::min);
        if lo.abs() > 0.5 {
            w.push(format!(
                "{}: the smallest {label} value is {} dB, not 0: the file's values may not be relative to its gain",
                m.file,
                js::fmt_num(round2(lo))
            ));
        }
        if pts.iter().any(|p| p.0 < 0.0 || p.0 > 360.0) {
            w.push(format!("{}: some {label} angles are outside 0-360 degrees and were wrapped", m.file));
        }
    }
    if let Some((a, b)) = band_range(m) {
        if m.freq_mhz < a || m.freq_mhz > b {
            w.push(format!(
                "{}: FREQUENCY {} MHz is outside the band {}-{} MHz the file names",
                m.file,
                js::fmt_num(m.freq_mhz),
                js::fmt_num(a),
                js::fmt_num(b)
            ));
        }
    }
    if !(m.gain_dbi >= -10.0 && m.gain_dbi <= 30.0) {
        w.push(format!("{}: a gain of {} dBi is unusual for an indoor antenna", m.file, js::fmt_num(m.gain_dbi)));
    }
    w
}

/// `{ files: [{ name, text }] }` → `{ patterns: [...], rejected: [{ file, error }] }`.
pub fn parse_request(req: &Value) -> Result<Value, String> {
    let files = req.get("files").and_then(Value::as_array).ok_or("patternParse: files is required")?;
    let mut patterns = vec![];
    let mut rejected = vec![];
    for f in files {
        let name = f.get("name").and_then(Value::as_str).unwrap_or("pattern.msi");
        let text = f.get("text").and_then(Value::as_str).unwrap_or("");
        match parse_msi(text, name) {
            Ok(m) => {
                let c = cuts(&m);
                patterns.push(json!({
                    "file": m.file,
                    "name": m.name,
                    "freqMHz": m.freq_mhz,
                    "gainDbi": m.gain_dbi,
                    "horizontal": pairs(&m.horizontal),
                    "vertical": pairs(&m.vertical),
                    "cuts": { "gainDbi": c.gain_dbi, "h": c.h, "v": c.v, "maxAttDb": c.max_att_db, "source": c.source },
                    "summary": summary(&c),
                    "warnings": warnings(&m),
                    // the band the file is for (null: only its FREQUENCY, used within ±15 %)
                    "fromMHz": band_range(&m).map(|r| r.0),
                    "toMHz": band_range(&m).map(|r| r.1),
                    "make": m.info("MAKE"),
                    "polarization": m.info("POLARIZATION"),
                    "comment": m.info("COMMENT"),
                }));
            }
            Err(e) => rejected.push(json!({ "file": name, "error": e })),
        }
    }
    Ok(json!({ "patterns": patterns, "rejected": rejected }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn omni_file(peak_below: i32) -> String {
        let mut s = String::from("NAME Test omni\nFREQUENCY 3500\nGAIN 4 dBi\nHORIZONTAL 360\n");
        for a in 0..360 {
            s.push_str(&format!("{a} 0\n"));
        }
        s.push_str("VERTICAL 360\n");
        for a in 0..360 {
            // distance from the peak direction, below the horizon at `peak_below`
            let d = ((a - peak_below + 540) % 360 - 180).abs() as f64;
            s.push_str(&format!("{a} {}\n", (12.0 * (d / 60.0).powi(2)).min(25.0)));
        }
        s
    }

    #[test]
    fn reads_an_omni_and_finds_its_peak() {
        let m = parse_msi(&omni_file(40), "omni.msi").unwrap();
        assert_eq!(m.freq_mhz, 3500.0);
        assert_eq!(m.horizontal.len(), 360);
        let c = cuts(&m);
        assert_eq!(c.h.len(), 360);
        assert_eq!(c.v.len(), 181);
        assert_eq!(c.v[130], 0.0); // zenith 130 = 40 degrees below the horizon
        let s = summary(&c);
        assert_eq!(s["omni"], true);
        assert_eq!(s["peakBelowHorizonDeg"], 40.0);
        assert!(s["vBeamwidthDeg"].as_f64().unwrap() > 55.0 && s["vBeamwidthDeg"].as_f64().unwrap() < 65.0);
    }

    #[test]
    fn dbd_gain_and_errors() {
        let m = parse_msi("FREQUENCY 900\nGAIN 5 dBd\nHORIZONTAL 4\n0 0\n90 3\n180 20\n270 3\nVERTICAL 4\n0 0\n90 10\n180 20\n270 10\n", "p.msi").unwrap();
        assert!((m.gain_dbi - 7.15).abs() < 1e-12);
        assert_eq!(parse_msi("FREQUENCY 900\n", "x.msi").unwrap_err(), "x.msi: no GAIN line");
        assert_eq!(parse_msi("GAIN 3\n", "x.msi").unwrap_err(), "x.msi: no FREQUENCY line");
        let s = summary(&cuts(&m));
        assert_eq!(s["omni"], false);
        assert_eq!(s["frontToBackDb"], 20.0);
    }

    #[test]
    fn band_ranges_from_comment_name_or_file() {
        let base = "FREQUENCY 2195\nGAIN 3 dBi\nHORIZONTAL 4\n0 0\n90 0\n180 0\n270 0\nVERTICAL 4\n0 0\n90 1\n180 0\n270 9\n";
        let m = parse_msi(&format!("NAME X_600-960MHz\nCOMMENT Omni 600-6000 MHz_NF; band 1690-2700 MHz; MIMO\n{base}"), "a.msi").unwrap();
        assert_eq!(band_range(&m), Some((1690.0, 2700.0)));
        let m = parse_msi(&format!("NAME FR-X_3300-6000MHz\n{base}"), "a.msi").unwrap();
        assert_eq!(band_range(&m), Some((3300.0, 6000.0)));
        let m = parse_msi(base, "FR - 698-960 MHz.msi").unwrap();
        assert_eq!(band_range(&m), Some((698.0, 960.0)));
        let m = parse_msi(&format!("NAME 0660-35\n{base}"), "p.msi").unwrap();
        assert_eq!(band_range(&m), None);
    }

    #[test]
    fn round2_is_math_round() {
        assert_eq!(round2(-0.125), -0.12); // Math.round(-12.5) = -12
        assert_eq!(round2(0.125), 0.13);
    }
}
