//! The shared golden fixtures (contracts/rf-signal-flow/fixtures/golden.json),
//! checked the same way as test/rfSignalFlow.test.js and worker/tests/test_signal_flow.py.

use rf_core::contract::Contract;
use rf_core::flow::evaluate;
use serde_json::Value;

fn near(actual: &Value, expected: &Value, tol: f64, label: &str) {
    if expected.is_null() {
        assert!(actual.is_null(), "{label}: expected null, got {actual}");
        return;
    }
    let (a, e) = (actual.as_f64(), expected.as_f64().unwrap());
    assert!(a.is_some_and(|a| (a - e).abs() <= tol), "{label}: expected {e}, got {actual}");
}

fn ids(v: &Value) -> Option<Vec<String>> {
    v.as_array().map(|a| a.iter().map(|x| x.as_str().unwrap().to_string()).collect())
}

#[test]
fn golden_fixtures() {
    let raw = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../contracts/rf-signal-flow/fixtures/golden.json")).unwrap();
    let golden: Value = serde_json::from_str(&raw).unwrap();
    let tol = golden["toleranceDb"].as_f64().unwrap();
    let cases = golden["cases"].as_array().unwrap();
    assert!(cases.len() >= 17);
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let carriers = ids(&case["carrierIds"]);
        let r = evaluate(&Contract::parse(&case["input"]), carriers.as_deref()).to_json();
        let x = &case["expect"];
        for a in x["antennas"].as_array().into_iter().flatten() {
            let entry = r["antennas"][a["componentId"].as_str().unwrap()]["ports"][a["portId"].as_str().unwrap()]
                .as_array()
                .and_then(|l| l.iter().find(|e| e["signalId"] == a["signalId"]))
                .unwrap_or_else(|| panic!("{name}: {} should reach {}", a["signalId"], a["componentId"]));
            for f in ["inputDbm", "eirpDbm", "pathLossDb"] {
                if a.get(f).is_some() {
                    near(&entry[f], &a[f], tol, &format!("{name} {f}"));
                }
            }
            if let Some(chain) = a["chain"].as_array() {
                let got = entry["chain"].as_array().unwrap();
                let kinds: Vec<&Value> = got.iter().map(|s| &s["kind"]).collect();
                let want: Vec<&Value> = chain.iter().map(|s| &s[0]).collect();
                assert_eq!(kinds, want, "{name}: chain kinds");
                for (i, s) in chain.iter().enumerate() {
                    near(&got[i]["lossDb"], &s[1], tol, &format!("{name} step {i} loss"));
                    near(&got[i]["powerAfterDbm"], &s[2], tol, &format!("{name} step {i} power"));
                }
            }
        }
        if x["antennas"].as_array().is_some_and(|a| a.is_empty()) {
            for a in r["antennas"].as_object().unwrap().values() {
                let fed = a["ports"].as_object().unwrap().values().flat_map(|l| l.as_array().unwrap()).filter(|e| e["evaluated"] == true).count();
                assert_eq!(fed, 0, "{name}: no antenna is fed");
            }
        }
        for c in x["cables"].as_array().into_iter().flatten() {
            let entry = &r["cables"][c["cableId"].as_str().unwrap()]["signals"][c["signalId"].as_str().unwrap()];
            assert!(!entry.is_null(), "{name}: {} should travel on {}", c["signalId"], c["cableId"]);
            for f in ["inputDbm", "cableDb", "connectorsDb", "outputDbm"] {
                if c.get(f).is_some() {
                    near(&entry[f], &c[f], tol, &format!("{name} cable {f}"));
                }
            }
        }
        for t in x["transfers"].as_array().into_iter().flatten() {
            let entry = r["components"][t["componentId"].as_str().unwrap()]["transfers"]
                .as_array()
                .and_then(|l| l.iter().find(|e| e["signalId"] == t["signalId"] && e["inputPort"] == t["inputPort"] && e["outputPort"] == t["outputPort"]))
                .unwrap_or_else(|| panic!("{name}: transfer"));
            for f in ["inputDbm", "lossDb", "outputDbm"] {
                if t.get(f).is_some() {
                    near(&entry[f], &t[f], tol, &format!("{name} transfer {f}"));
                }
            }
        }
        for p in x["ports"].as_array().into_iter().flatten() {
            near(&r["ports"][p["key"].as_str().unwrap()]["compositeDbm"], &p["compositeDbm"], tol, &format!("{name} port"));
        }
        for c in x["components"].as_array().into_iter().flatten() {
            for f in ["compositeInDbm", "compositeOutDbm"] {
                if c.get(f).is_some() {
                    near(&r["components"][c["componentId"].as_str().unwrap()][f], &c[f], tol, &format!("{name} {f}"));
                }
            }
        }
        for (id, status) in x["signalStatus"].as_object().into_iter().flatten() {
            let s = r["signals"].as_array().unwrap().iter().find(|s| s["signalId"] == id.as_str()).map(|s| &s["status"]);
            assert_eq!(s, Some(status), "{name}: status of {id}");
        }
        for (id, state) in x["antennaStates"].as_object().into_iter().flatten() {
            assert_eq!(&r["antennas"][id]["state"], state, "{name}: state of {id}");
        }
        if let Some(codes) = x["issueCodes"].as_array() {
            let mut want: Vec<&str> = codes.iter().map(|c| c.as_str().unwrap()).collect();
            let mut got: Vec<&str> = r["issues"].as_array().unwrap().iter().map(|i| i["code"].as_str().unwrap()).collect();
            want.sort();
            got.sort();
            assert_eq!(got, want, "{name}: issue codes");
        }
    }
}
