//! JavaScript semantics the engine reproduces: number coercion, number
//! formatting in messages (`${x}` and `x.toFixed(2)`) and the dB/mW maths, so
//! results and texts match the JavaScript and Python engines.

use serde_json::Value;

/// `Number.isFinite(v) ? v : None`, without coercion.
pub fn finite(v: Option<&Value>) -> Option<f64> {
    match v {
        Some(Value::Number(n)) => n.as_f64().filter(|x| x.is_finite()),
        _ => None,
    }
}

/// `Number(v) || 0`.
pub fn num_or_zero(v: Option<&Value>) -> f64 {
    let x = match v {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.trim().parse().unwrap_or(0.0),
        Some(Value::Bool(true)) => 1.0,
        _ => 0.0,
    };
    if x.is_nan() {
        0.0
    } else {
        x
    }
}

pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// A value as JavaScript prints it inside a template string.
pub fn text(v: Option<&Value>) -> String {
    match v {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.as_f64().map(fmt_num).unwrap_or_default(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(other) => other.to_string(),
    }
}

/// `String(x)` for a number (1800, not 1800.0; shortest round-trip digits).
pub fn fmt_num(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if x == 0.0 {
        return "0".into();
    }
    let a = x.abs();
    if (1e-7..1e21).contains(&a) {
        format!("{x}")
    } else {
        // exponent form, as JavaScript writes it: 1e+21, 1.5e-7
        let s = format!("{x:e}");
        match s.split_once('e') {
            Some((m, e)) if !e.starts_with('-') => format!("{m}e+{e}"),
            _ => s,
        }
    }
}

/// An optional number as JavaScript prints `${x}` (null or undefined when absent).
pub fn fmt_opt(x: Option<f64>, absent: &str) -> String {
    x.map(fmt_num).unwrap_or_else(|| absent.into())
}

/// `x.toFixed(2)`: ties round away from zero, like JavaScript.
pub fn to_fixed2(x: f64) -> String {
    let exact = format!("{:.60}", x.abs());
    if let Some((_, frac)) = exact.split_once('.') {
        let tail = &frac[2..];
        if tail.starts_with('5') && tail[1..].bytes().all(|b| b == b'0') {
            let up = (x.abs() * 100.0).floor() + 1.0;
            let s = format!("{:.2}", up / 100.0);
            return if x < 0.0 { format!("-{s}") } else { s };
        }
    }
    format!("{x:.2}")
}

pub fn dbm_to_mw(dbm: f64) -> f64 {
    libm::pow(10.0, dbm / 10.0)
}

pub fn mw_to_dbm(mw: f64) -> f64 {
    10.0 * libm::log10(mw)
}

pub fn watts_to_dbm(w: f64) -> f64 {
    10.0 * libm::log10(w) + 30.0
}

pub fn dbm_to_watts(dbm: f64) -> f64 {
    libm::pow(10.0, (dbm - 30.0) / 10.0)
}

/// Composite power of independent signals: Σ 10^(Pi/10) mW; None when nothing is known.
pub fn composite_dbm(powers: impl IntoIterator<Item = Option<f64>>) -> Option<f64> {
    let mut mw = 0.0;
    let mut any = false;
    for p in powers.into_iter().flatten() {
        mw += dbm_to_mw(p);
        any = true;
    }
    any.then(|| mw_to_dbm(mw))
}

/// JSON number (null when absent or not finite).
pub fn jnum(x: Option<f64>) -> Value {
    x.and_then(serde_json::Number::from_f64).map(Value::Number).unwrap_or(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_print_like_javascript() {
        assert_eq!(fmt_num(1800.0), "1800");
        assert_eq!(fmt_num(1842.5), "1842.5");
        assert_eq!(fmt_num(0.1 + 0.2), "0.30000000000000004");
        assert_eq!(fmt_num(-3.0), "-3");
        assert_eq!(to_fixed2(1.005), "1.00"); // 1.005 is below the tie in binary
        assert_eq!(to_fixed2(0.125), "0.13");
        assert_eq!(to_fixed2(43.0102999), "43.01");
        assert_eq!(to_fixed2(-0.125), "-0.13");
    }
}
