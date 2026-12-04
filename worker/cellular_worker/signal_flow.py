"""Port-aware RF signal propagation (contract rf-signal-flow, version 1).

The same algorithm as src/infra/cellular/engine/signalFlow.js. The application
resolves every piece of equipment into an explicit loss matrix before either
engine runs, so both evaluate identical inputs; the golden fixtures in
contracts/rf-signal-flow/fixtures and the cross-engine test keep them equal.

Units: dBm, dB, dBi, MHz, m, W. Independent signals are combined only as
linear (mW) composite power; individual signals never merge.
"""
from bisect import insort
from math import isfinite, log, log10

RF_ENGINE = {"name": "port-rf-signal-flow", "version": "1.0.0", "contract": 1}
TOLERANCE_DB = 1e-6
STATUS_RANK = {"evaluated": 0, "inactive": 1, "unevaluated": 2, "unsupported": 3, "invalid": 4}


def _finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and isfinite(value)


def watts_to_dbm(watts):
    return 10 * log10(watts) + 30


def dbm_to_watts(dbm):
    return 10 ** ((dbm - 30) / 10)


def composite_dbm(powers):
    total, known = 0.0, False
    for power in powers:
        if _finite(power):
            total += 10 ** (power / 10)
            known = True
    return 10 * log10(total) if known else None


def table_loss(table, freq):
    if _finite(table):
        return table, None
    if not isinstance(table, list) or not table:
        return None, "no loss data"
    rows = sorted(table, key=lambda r: r["freqMHz"])
    lo, hi = rows[0]["freqMHz"], rows[-1]["freqMHz"]
    if not (lo <= freq <= hi):
        return None, f"no loss data at {_num(freq)} MHz (table covers {_num(lo)}-{_num(hi)} MHz)"
    for a, b in zip(rows, rows[1:]):
        if a["freqMHz"] <= freq <= b["freqMHz"]:
            if b["freqMHz"] == a["freqMHz"]:
                return a["loss"], None
            t = (log(freq) - log(a["freqMHz"])) / (log(b["freqMHz"]) - log(a["freqMHz"]))
            return a["loss"] + t * (b["loss"] - a["loss"]), None
    return rows[-1]["loss"], None


def _num(value):
    """Numbers in messages as JavaScript prints them (1800, not 1800.0)."""
    if _finite(value) and float(value).is_integer():
        return str(int(value))
    return str(value)


def _key(component, port):
    return f"{component}|{port}"


def _is_in(port):
    return port.get("direction") in ("in", "bidirectional")


def _is_out(port):
    return port.get("direction") in ("out", "bidirectional")


def _in_range(freq, lo, hi):
    return (not _finite(lo) or freq >= lo) and (not _finite(hi) or freq <= hi)


def chain_of(state):
    out, step = [], state.get("step")
    while step:
        out.append({k: v for k, v in step.items() if k != "prev"})
        step = step.get("prev")
    return out[::-1]


def evaluate(contract, carrier_ids=None):
    issues = []

    def issue(level, code, text, **extra):
        issues.append(dict(level=level, code=code, text=text, **extra))

    want = set(carrier_ids) if carrier_ids is not None else None
    carriers = {c["id"]: c for c in contract.get("carriers", [])}
    components = {}
    for c in contract.get("components", []):
        components[c["id"]] = dict(c, portMap={p["id"]: p for p in c.get("ports", [])})

    def port(component, port_id):
        found = components.get(component)
        return found["portMap"].get(port_id) if found else None

    cables_from, succ = {}, {}
    indeg = {cid: 0 for cid in components}
    cables = []
    for cable in sorted(contract.get("cables", []), key=lambda c: c["id"]):
        start, end = cable.get("from") or {}, cable.get("to") or {}
        a, b = port(start.get("componentId"), start.get("portId")), port(end.get("componentId"), end.get("portId"))
        if not a or not b or not _is_out(a) or not _is_in(b) or start["componentId"] == end["componentId"]:
            issue("error", "invalid-cable",
                  f"cable {cable['id']}: its endpoints are not an output port and an input port of two components",
                  cableId=cable["id"])
            continue
        cables.append(cable)
        cables_from.setdefault(_key(start["componentId"], start["portId"]), []).append(cable)
        nxt = succ.setdefault(start["componentId"], set())
        if end["componentId"] not in nxt:
            nxt.add(end["componentId"])
            indeg[end["componentId"]] += 1

    order, remaining = [], dict(indeg)
    ready = sorted(cid for cid, n in indeg.items() if n == 0)
    while ready:
        cid = ready.pop(0)
        order.append(cid)
        for to in sorted(succ.get(cid, ())):
            remaining[to] -= 1
            if remaining[to] == 0:
                insort(ready, to)
    ordered = set(order)
    looped = sorted(cid for cid in components if cid not in ordered)
    if looped:
        issue("error", "loop",
              f"the cables form a directed loop through {', '.join(looped)}: those components are not evaluated",
              componentIds=looped)
    looped = set(looped)

    port_states, poisoned, signals = {}, {}, {}
    component_results, cable_results, antenna_results, port_results = {}, {}, {}, {}

    def escalate(sig, status, reason, block=None):
        if not sig:
            return
        if status != "inactive" and STATUS_RANK[status] > STATUS_RANK[sig["status"]]:
            sig["status"] = status
        if reason and reason not in sig["reasons"]:
            sig["reasons"].append(reason)
        if block:
            sig["blocked"].append(block)

    def comp_result(cid):
        if cid not in component_results:
            component_results[cid] = dict(componentId=cid, type=components.get(cid, {}).get("type"), transfers=[],
                                          blocked=[], inactive=[], compositeInDbm=None, compositeOutDbm=None,
                                          ratingWarnings=[])
        return component_results[cid]

    def deliver(component, port_id, state):
        k = _key(component, port_id)
        if state["signalId"] in poisoned.get(k, ()):
            return
        bucket = port_states.setdefault(k, {})
        if state["signalId"] in bucket:
            del bucket[state["signalId"]]
            poisoned.setdefault(k, set()).add(state["signalId"])
            reason = (f"reaches {component} {port_id} through more than one path; "
                      "coherent recombination of one signal is not calculated")
            escalate(signals.get(state["signalId"]), "unsupported", reason,
                     dict(componentId=component, portId=port_id, code="coherent-recombination", reason=reason))
            issue("error", "coherent-recombination", f"signal {state['signalId']} {reason}",
                  signalId=state["signalId"], carrierId=state["carrierId"], componentId=component)
            return
        bucket[state["signalId"]] = state

    def block(state, component, port_id, code, reason):
        if code == "inactive":
            status = "inactive"
        elif code in ("out-of-band", "no-loss-data"):
            status = "invalid"
        else:
            status = "unsupported"
        escalate(signals.get(state["signalId"]), status, reason,
                 dict(componentId=component, portId=port_id, code=code, reason=reason))
        result = comp_result(component)
        (result["inactive"] if code == "inactive" else result["blocked"]).append(
            dict(signalId=state["signalId"], portId=port_id, code=code, reason=reason))
        if code != "inactive":
            issue("error", code, f"signal {state['signalId']} at {component} {port_id}: {reason}",
                  signalId=state["signalId"], carrierId=state["carrierId"], componentId=component)

    def inject(sig, src, carrier):
        freq = carrier["dlFreqMHz"]
        if sig["status"] in ("inactive", "invalid"):
            return
        p = port(src["btsId"], src["portId"])
        if not p or not _is_out(p):
            escalate(sig, "invalid", f"source port {src['portId']} does not exist on {src['btsId']}")
            return
        if not p.get("enabled"):
            reason = f"source port {src['portId']} is disabled"
            escalate(sig, "inactive", reason, dict(componentId=src["btsId"], portId=src["portId"], code="inactive", reason=reason))
            return
        if not _in_range(freq, p.get("fromMHz"), p.get("toMHz")):
            escalate(sig, "invalid", f"{_num(freq)} MHz is outside source port {src['portId']} "
                                     f"({_num(p.get('fromMHz'))}-{_num(p.get('toMHz'))} MHz)")
            return
        evaluated = sig["status"] == "evaluated" and sig["allocatedPowerDbm"] is not None
        if not evaluated and sig["status"] == "evaluated":
            escalate(sig, "unevaluated", "no allocated output power")
        power = sig["allocatedPowerDbm"] if evaluated else None
        deliver(src["btsId"], src["portId"], dict(
            signalId=sig["signalId"], carrierId=sig["carrierId"], freqMHz=freq, powerDbm=power, lossDb=0,
            step=dict(kind="source", componentId=src["btsId"], radioUnitId=sig["radioUnitId"], portId=src["portId"],
                      lossDb=0, powerAfterDbm=power)))

    def source_order(s):
        return (s["signalId"], s["btsId"], s["portId"])

    for src in sorted(contract.get("sources", []), key=source_order):
        if want is not None and src["carrierId"] not in want:
            continue
        carrier = carriers.get(src["carrierId"])
        existing = signals.get(src["signalId"])
        if existing:
            if not carrier or not _finite(carrier.get("dlFreqMHz")) or carrier["dlFreqMHz"] <= 0:
                continue
            existing["portIds"].append(src["portId"])
            inject(existing, src, carrier)
            continue
        status = src.get("status") or "invalid"
        sig = dict(
            signalId=src["signalId"], carrierId=src["carrierId"],
            operator=(carrier or {}).get("operator"), technology=(carrier or {}).get("technology"),
            band=(carrier or {}).get("band"), dlFreqMHz=(carrier or {}).get("dlFreqMHz"),
            ulFreqMHz=(carrier or {}).get("ulFreqMHz"), bandwidthMHz=(carrier or {}).get("bandwidthMHz"),
            predictionSupported=bool((carrier or {}).get("predictionSupported")),
            sectorId=src.get("sectorId"), branch=src.get("branch"), btsId=src["btsId"],
            radioUnitId=src.get("radioUnitId"), portId=src["portId"], portIds=[src["portId"]], origin=src.get("origin"),
            configuredPowerDbm=src.get("configuredPowerDbm") if _finite(src.get("configuredPowerDbm")) else None,
            allocatedPowerDbm=src.get("allocatedPowerDbm") if _finite(src.get("allocatedPowerDbm")) else None,
            sameCellCombining=src.get("sameCellCombining"),
            status="evaluated" if status == "ok" else status,
            reasons=list(src.get("reasons") or []), blocked=[], antennaPorts=0,
        )
        signals[sig["signalId"]] = sig
        if not carrier:
            escalate(sig, "invalid", f"carrier {src['carrierId']} is not defined")
            continue
        freq = carrier.get("dlFreqMHz")
        if not _finite(freq) or freq <= 0:
            escalate(sig, "invalid", "the carrier has no valid downlink frequency")
            continue
        inject(sig, src, carrier)

    def advance(state, step):
        power = state["powerDbm"] - step["lossDb"] if _finite(state["powerDbm"]) else None
        return dict(state, powerDbm=power, lossDb=state["lossDb"] + step["lossDb"],
                    step=dict(step, powerAfterDbm=power, prev=state["step"]))

    def record_port(component, p, states):
        items = sorted(states.values(), key=lambda s: s["signalId"])
        composite = composite_dbm([s["powerDbm"] for s in items])
        port_results[_key(component, p["id"])] = dict(
            componentId=component, portId=p["id"], direction=p["direction"],
            signals=[dict(signalId=s["signalId"], carrierId=s["carrierId"], powerDbm=s["powerDbm"]) for s in items],
            compositeDbm=composite, incomplete=any(not _finite(s["powerDbm"]) for s in items))
        rating = p.get("maxPowerW")
        if _finite(rating) and rating > 0 and composite is not None and composite > watts_to_dbm(rating) + TOLERANCE_DB:
            text = f"{component} {p['id']}: composite {composite:.2f} dBm is above the port rating of {_num(rating)} W"
            comp_result(component)["ratingWarnings"].append(text)
            issue("warning", "power-rating", text, componentId=component, portId=p["id"])
        return items

    for cid in order:
        c = components[cid]
        ins = [p for p in c["portMap"].values() if _is_in(p)]
        outs = [p for p in c["portMap"].values() if _is_out(p)]
        fed = [(p, port_states[_key(cid, p["id"])]) for p in ins if port_states.get(_key(cid, p["id"]))]
        in_lists = [(p, record_port(cid, p, states)) for p, states in fed]
        result = comp_result(cid)
        result["compositeInDbm"] = composite_dbm([s["powerDbm"] for _, items in in_lists for s in items])
        rating = c.get("maxPowerW")
        if _finite(rating) and rating > 0 and result["compositeInDbm"] is not None and \
                result["compositeInDbm"] > watts_to_dbm(rating) + TOLERANCE_DB:
            text = f"{cid}: composite input {result['compositeInDbm']:.2f} dBm is above the rating of {_num(rating)} W"
            result["ratingWarnings"].append(text)
            issue("warning", "power-rating", text, componentId=cid)

        if c.get("type") == "antenna":
            ports = {}
            for p, items in in_lists:
                entries = []
                for s in items:
                    sig = signals.get(s["signalId"])
                    if not p.get("enabled"):
                        block(s, cid, p["id"], "inactive", f"antenna port {p['id']} is disabled")
                        continue
                    if not _in_range(s["freqMHz"], p.get("fromMHz"), p.get("toMHz")):
                        block(s, cid, p["id"], "out-of-band",
                              f"{_num(s['freqMHz'])} MHz is outside antenna port {p['id']} "
                              f"({_num(p.get('fromMHz'))}-{_num(p.get('toMHz'))} MHz)")
                        continue
                    gain = (c.get("gainDbi") or {}).get(s["carrierId"])
                    known = _finite(gain)
                    if not known:
                        issue("warning", "missing-gain",
                              f"{cid}: no antenna gain at {_num(s['freqMHz'])} MHz: EIRP not calculated",
                              componentId=cid, carrierId=s["carrierId"])
                    if sig:
                        sig["antennaPorts"] += 1
                    entries.append(dict(
                        signalId=s["signalId"], carrierId=s["carrierId"], operator=(sig or {}).get("operator"),
                        sectorId=(sig or {}).get("sectorId"), branch=(sig or {}).get("branch"), freqMHz=s["freqMHz"],
                        btsId=(sig or {}).get("btsId"), radioUnitId=(sig or {}).get("radioUnitId"),
                        sourcePortId=(sig or {}).get("portId"), origin=(sig or {}).get("origin"),
                        sourcePowerDbm=(sig or {}).get("allocatedPowerDbm"), inputDbm=s["powerDbm"],
                        pathLossDb=s["lossDb"], gainDbi=gain if known else None,
                        eirpDbm=s["powerDbm"] + gain if known and _finite(s["powerDbm"]) else None,
                        evaluated=_finite(s["powerDbm"]), chain=chain_of(s)))
                ports[p["id"]] = entries
            antenna_results[cid] = dict(componentId=cid, ports=ports)
            continue

        out_states = {p["id"]: {} for p in outs}
        if c.get("type") == "bts":
            for p in outs:
                for sid, s in (port_states.get(_key(cid, p["id"])) or {}).items():
                    out_states[p["id"]][sid] = s
        elif fed:
            transfer = c.get("transfer") or dict(kind="unsupported", reason="no transfer data")
            active = []
            for p, items in in_lists:
                if not p.get("enabled"):
                    for s in items:
                        block(s, cid, p["id"], "inactive", f"input port {p['id']} is disabled")
                else:
                    active.append((p, items))
            if transfer.get("kind") != "matrix":
                for p, items in active:
                    for s in items:
                        block(s, cid, p["id"], "unsupported-equipment",
                              transfer.get("reason") or "the equipment has no supported transfer model")
            elif len(active) > 1 and not transfer.get("multiInput"):
                reason = f"{len(active)} inputs carry signals and the equipment has no multi-input transfer data"
                for p, items in active:
                    for s in items:
                        block(s, cid, p["id"], "unsupported-multi-input", reason)
            else:
                for p, items in active:
                    paths = [x for x in transfer.get("paths", []) if x["input"] == p["id"]]
                    for s in items:
                        f = s["freqMHz"]
                        if not _in_range(f, p.get("fromMHz"), p.get("toMHz")) or \
                                not _in_range(f, transfer.get("fromMHz"), transfer.get("toMHz")):
                            lo = p.get("fromMHz") if _finite(p.get("fromMHz")) else transfer.get("fromMHz")
                            hi = p.get("toMHz") if _finite(p.get("toMHz")) else transfer.get("toMHz")
                            block(s, cid, p["id"], "out-of-band",
                                  f"{_num(f)} MHz is outside the passband ({_num(lo)}-{_num(hi)} MHz)")
                            continue
                        if not paths:
                            block(s, cid, p["id"], "no-transfer-path", f"no transfer data from port {p['id']}")
                            continue
                        usable = [x for x in paths if _in_range(f, x.get("fromMHz"), x.get("toMHz"))]
                        if not usable:
                            block(s, cid, p["id"], "out-of-band",
                                  f"{_num(f)} MHz is outside every passband of port {p['id']}")
                            continue
                        for path in sorted(usable, key=lambda x: x["output"]):
                            loss, error = table_loss(path.get("loss"), f)
                            if error or not (loss >= 0):
                                block(s, cid, p["id"], "no-loss-data", f"{p['id']} → {path['output']}: {error or 'invalid loss'}")
                                continue
                            out = advance(s, dict(kind=c["type"], componentId=cid, inputPort=p["id"],
                                                  outputPort=path["output"], basis=path.get("basis"), lossDb=loss))
                            result["transfers"].append(dict(
                                signalId=s["signalId"], carrierId=s["carrierId"], inputPort=p["id"],
                                outputPort=path["output"], inputDbm=s["powerDbm"], lossDb=loss,
                                outputDbm=out["powerDbm"], basis=path.get("basis")))
                            bucket = out_states.get(path["output"])
                            if bucket is None:
                                block(s, cid, p["id"], "invalid-transfer", f"transfer path to unknown port {path['output']}")
                                continue
                            k = _key(cid, path["output"])
                            if s["signalId"] in bucket:
                                del bucket[s["signalId"]]
                                reason = (f"reaches {cid} {path['output']} from more than one input; "
                                          "coherent recombination of one signal is not calculated")
                                escalate(signals.get(s["signalId"]), "unsupported", reason,
                                         dict(componentId=cid, portId=path["output"], code="coherent-recombination",
                                              reason=reason))
                                issue("error", "coherent-recombination", f"signal {s['signalId']} {reason}",
                                      signalId=s["signalId"], carrierId=s["carrierId"], componentId=cid)
                                poisoned.setdefault(k, set()).add(s["signalId"])
                                continue
                            if s["signalId"] in poisoned.get(k, ()):
                                continue
                            bucket[s["signalId"]] = out

        out_all = []
        for p in outs:
            states = out_states[p["id"]]
            if not states:
                continue
            items = record_port(cid, p, states)
            out_all.extend(items)
            if not p.get("enabled") and c.get("type") != "bts":
                for s in items:
                    block(s, cid, p["id"], "inactive", f"output port {p['id']} is disabled")
                continue
            for cable in cables_from.get(_key(cid, p["id"]), []):
                res = cable_results.setdefault(cable["id"], dict(
                    cableId=cable["id"], **{"from": cable["from"], "to": cable["to"]}, lengthM=cable.get("lengthM"),
                    estimated=bool(cable.get("estimated")), signals={}, compositeInDbm=None, compositeOutDbm=None))
                outgoing = []
                for s in items:
                    per100, error = table_loss(cable.get("lossDbPer100m"), s["freqMHz"])
                    length = cable.get("lengthM")
                    if error or not (_finite(length) and length >= 0):
                        reason = f"cable {cable['id']}: {error or 'invalid length'}"
                        escalate(signals.get(s["signalId"]), "invalid", reason,
                                 dict(cableId=cable["id"], code="no-loss-data", reason=reason))
                        issue("error", "no-loss-data", f"signal {s['signalId']}: {reason}",
                              signalId=s["signalId"], carrierId=s["carrierId"], cableId=cable["id"])
                        continue
                    cable_db = per100 * length / 100
                    connectors_db = (cable.get("connectors") or 0) * (cable.get("connectorLossDb") or 0)
                    extra_db = cable.get("extraLossDb") or 0
                    st = advance(s, dict(kind="cable", cableId=cable["id"], fromComponentId=cable["from"]["componentId"],
                                         fromPortId=cable["from"]["portId"], toComponentId=cable["to"]["componentId"],
                                         toPortId=cable["to"]["portId"], lengthM=length, freqMHz=s["freqMHz"],
                                         lossDb=cable_db))
                    if connectors_db:
                        st = advance(st, dict(kind="connectors", cableId=cable["id"],
                                              connectors=cable.get("connectors") or 0, lossDb=connectors_db))
                    if extra_db:
                        st = advance(st, dict(kind="extra", cableId=cable["id"], lossDb=extra_db))
                    res["signals"][s["signalId"]] = dict(
                        signalId=s["signalId"], carrierId=s["carrierId"], freqMHz=s["freqMHz"], inputDbm=s["powerDbm"],
                        cableDb=cable_db, connectorsDb=connectors_db, extraDb=extra_db,
                        totalDb=cable_db + connectors_db + extra_db, outputDbm=st["powerDbm"])
                    outgoing.append(st)
                res["compositeInDbm"] = composite_dbm([x["inputDbm"] for x in res["signals"].values()])
                res["compositeOutDbm"] = composite_dbm([x["outputDbm"] for x in res["signals"].values()])
                rating = cable.get("maxPowerW")
                if _finite(rating) and rating > 0 and res["compositeInDbm"] is not None and \
                        res["compositeInDbm"] > watts_to_dbm(rating) + TOLERANCE_DB:
                    issue("warning", "power-rating",
                          f"cable {cable['id']}: composite {res['compositeInDbm']:.2f} dBm is above its rating of {_num(rating)} W",
                          cableId=cable["id"])
                for st in outgoing:
                    deliver(cable["to"]["componentId"], cable["to"]["portId"], st)
        result["compositeOutDbm"] = composite_dbm([s["powerDbm"] for s in out_all])

    signal_list = []
    for sid in sorted(signals):
        s = signals[sid]
        if s["status"] == "evaluated" and not s["antennaPorts"]:
            if any(b.get("code") == "inactive" for b in s["blocked"]):
                s["status"] = "inactive"
            elif not s["blocked"]:
                s["reasons"].append("reaches no antenna")
        signal_list.append(s)
    for s in signal_list:
        if s["status"] == "unevaluated":
            issue("error", "unevaluated-signal", f"signal {s['signalId']}: {'; '.join(s['reasons']) or 'not evaluated'}",
                  signalId=s["signalId"], carrierId=s["carrierId"])
        elif s["status"] == "invalid" and not s["blocked"]:
            issue("error", "invalid-signal", f"signal {s['signalId']}: {'; '.join(s['reasons'])}",
                  signalId=s["signalId"], carrierId=s["carrierId"])

    cabled_to = {x["to"]["componentId"] for x in cables}
    blocked_at = {b.get("componentId") for s in signals.values() for b in s["blocked"] if b.get("code") != "inactive"}
    for cid, c in components.items():
        if c.get("type") != "antenna":
            continue
        res = antenna_results.setdefault(cid, dict(componentId=cid, ports={}))
        entries = [e for items in res["ports"].values() for e in items]
        connected = cid in cabled_to
        blocked_here = cid in blocked_at
        res["connected"] = connected
        res["state"] = ("invalid" if cid in looped else "unsupported" if blocked_here else
                        "evaluated" if any(e["evaluated"] for e in entries) else "fed" if entries else
                        "connected" if connected else "standalone")

    return dict(
        engine=RF_ENGINE,
        units=dict(power="dBm", loss="dB", gain="dBi", frequency="MHz", length="m", rating="W"),
        carrierIds=sorted(want) if want is not None else sorted(carriers),
        signals=signal_list, ports=port_results, components=component_results, cables=cable_results,
        antennas=antenna_results, issues=issues,
    )


def antenna_feeds(contract, carrier_id):
    """Antenna input power of one carrier, with the application's combination rules.

    Returns (feeds, cabled): feeds[antennaId] = dict(powerDbm, sectorId) for every
    antenna emitting the carrier; cabled = antennas that have an incoming cable
    (so a typed antenna power must not be used for them). Raises ValueError for
    every case the application refuses (rfSignals.js carrierFeeds), so a request
    that bypassed the application is never predicted with invented values.
    """
    result = evaluate(contract, [carrier_id])
    cabled = {c["to"]["componentId"] for c in contract.get("cables", [])}
    occupied = {(c["from"]["componentId"], c["from"]["portId"]) for c in contract.get("cables", [])}
    for s in result["signals"]:
        if any((s["btsId"], p) in occupied for p in s["portIds"]) and s["status"] in ("unsupported", "invalid", "unevaluated"):
            raise ValueError(f"signal {s['signalId']}: {'; '.join(s['reasons']) or s['status']}")
    for issue in result["issues"]:
        if issue["code"] in ("loop", "invalid-cable"):
            raise ValueError(issue["text"])
    feeds = {}
    for antenna_id, res in result["antennas"].items():
        entries = [dict(e, antennaPort=port) for port, items in res["ports"].items() for e in items]
        if not entries:
            continue
        if any(not e["evaluated"] for e in entries):
            raise ValueError(f"{antenna_id}: receives this carrier from a path that is not evaluated")
        if len({e["antennaPort"] for e in entries}) > 1:
            raise ValueError(f"{antenna_id}: the carrier arrives on several RF ports (multi-port prediction is not supported)")
        if len({e.get("sectorId") for e in entries}) > 1:
            raise ValueError(f"{antenna_id}: several cells of this carrier arrive at one antenna")
        if len(entries) == 1:
            power = entries[0]["inputDbm"]
        else:
            signals = {s["signalId"]: s for s in result["signals"]}
            units = {e.get("radioUnitId") or e["signalId"] for e in entries}
            if len({e.get("branch") or "" for e in entries}) > 1 or len(units) < len(entries) or \
                    not all(signals[e["signalId"]].get("sameCellCombining") == "incoherent" for e in entries):
                raise ValueError(f"{antenna_id}: same-cell signals of unknown phase relation are not combined")
            power = 10 * log10(sum(10 ** (e["inputDbm"] / 10) for e in entries))
        feeds[antenna_id] = dict(powerDbm=power, sectorId=entries[0].get("sectorId"))
    return feeds, cabled


def batch(request):
    """{cases: [{contract, carrierIds?, feedsFor?}]} -> {engine, results: [{flow, feeds?, error?}]}."""
    results = []
    for case in request.get("cases", []):
        out = dict(flow=evaluate(case["contract"], case.get("carrierIds")))
        if case.get("feedsFor"):
            try:
                feeds, _ = antenna_feeds(case["contract"], case["feedsFor"])
                out["feeds"] = feeds
            except ValueError as error:
                out["error"] = str(error)
        results.append(out)
    return dict(engine=RF_ENGINE, results=results)
