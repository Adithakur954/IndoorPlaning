"""Queued DAS optimization. Jobs return engineering data and two map references."""
from copy import deepcopy
import json
from math import hypot
from pathlib import Path

from .das_design import Design, floor_seed
from .das_network import EPS, GROUP, cable_geometry, number, outputs
from .das_routes import inside, xy
from .job import CellularJob


def _write(path, value):
    scratch = path.with_suffix(".tmp")
    scratch.write_text(json.dumps(value, allow_nan=False), encoding="utf-8")
    scratch.replace(path)


def prediction_input(designer, design, output, scene):
    profile = designer.profile
    contract = designer.raw.get("rfSignalNetwork")
    if contract:
        # port-aware network: carrier powers from the canonical RF contract
        from .signal_flow import antenna_feeds

        feeds, cabled = antenna_feeds(contract, designer.band["id"])
        nodes = {n["id"]: n for n in design["sources"] if n.get("kind") in {"das", "cellular"}}
    else:
        nodes, _, _, budgets = designer.evaluation(design)
    patterns, antennas = {}, []
    rooms = designer.raw.get("receiverRooms", [])
    active = designer.raw.get("carrierSectors")
    for antenna in nodes.values():
        if antenna["kind"] != "cellular" or antenna["floorId"] not in designer.heights:
            continue
        sector = antenna.get("sectorId")
        if contract:
            if antenna["id"] in feeds:
                sector = feeds[antenna["id"]]["sectorId"] or sector
            elif antenna["id"] in cabled:
                continue  # fed by cables, but not with this carrier
        if sector not in designer.sectors:
            sector = designer.default_sector
        if active is not None and sector not in active:
            continue
        model = antenna["antennaModelId"]
        pattern = profile["patterns"].get(model)
        if not pattern:
            raise ValueError(f"{antenna['name']}: antenna has no pattern at the selected band")
        key = f"{model}@{designer.band['freqMHz']:g}"
        patterns[key] = pattern
        height = number(antenna.get("heightM")) or designer.raw.get("newCellHeightM") or 3
        room = next((r for r in rooms if r["floorId"] == antenna["floorId"] and inside(xy(antenna), r["points"])), None)
        if room and number(room.get("height")) > 0:
            height = min(height, number(room["height"]) - .05)
        tilt = number(antenna.get("downtiltDeg"))
        azimuth = -number(antenna.get("azimuthDeg"))
        if designer.models[model].get("type") == "omni":
            azimuth = 0
        elif antenna.get("mount") == "ceiling":
            tilt = 90
        feed = feeds.get(antenna["id"], {}) if contract else budgets[0]["antennas"].get(antenna["id"], {})
        power = feed.get("powerDbm", number(antenna.get("inputPowerDbm"), None))
        if power is None:
            raise ValueError(f"{antenna['name']}: antenna input power is missing")
        antennas.append(dict(id=antenna["id"], name=antenna["name"], floorId=antenna["floorId"],
            sectorId=sector, position=[round(antenna["x"], 4), round(-antenna["z"], 4),
                round(designer.heights[antenna["floorId"]] + height, 4)],
            orientationDeg=[round(azimuth, 3), round(tilt, 3), 0], powerDbm=round(power, 3), pattern=key))
    if not antennas:
        return None
    sending = {a["sectorId"] for a in antennas}
    return {
        "mode": "cellular", "output_dir": str(output), "scene_dir": str(scene), "device": "auto",
        "carrier": designer.band, "patterns": patterns, "antennas": antennas,
        "sectors": [s for i, s in designer.sectors.items() if i in sending], "settings": profile["settings"],
    }


def coverage(designer, layout, radio_map, masks):
    key = tuple(radio_map["xCentersM"]), tuple(radio_map["zCentersM"])
    if key not in masks:
        rooms = [r for r in designer.raw["receiverRooms"] if r["floorId"] == designer.floor]
        excluded = [r["points"] for r in rooms if r.get("receiverGrid") == "excluded"]
        named = [r for r in rooms if r.get("receiverGrid") != "excluded"]
        footprint = [r["points"] for r in rooms] + designer.raw.get("receiverBoundaries", [])
        cells = [(i, j, (x, z)) for i, z in enumerate(key[1]) for j, x in enumerate(key[0])
                 if any(inside((x, z), polygon) for polygon in footprint) and
                 not any(inside((x, z), polygon) for polygon in excluded)]
        masks[key] = cells, [(r, [(i, j, p) for i, j, p in cells if inside(p, r["points"])]) for r in named]
    cells, room_cells = masks[key]

    def percent(grid, threshold, region):
        if not region:
            return None
        return 100 * sum(grid[i][j] is not None and grid[i][j] >= threshold for i, j, _ in region) / len(region)

    rsrp, sinr = radio_map["bestDbm"], radio_map["bestSinrDb"]
    received = percent(rsrp, layout["rsrpThreshold"], cells) or 0
    quality = percent(sinr, layout["sinrThreshold"], cells) or 0
    room_scores = [dict(id=r["id"], name=r.get("name"), target=r.get("dasCoveragePct"),
                        rsrp=percent(rsrp, layout["rsrpThreshold"], region)) for r, region in room_cells]
    shortfall = max(0, layout["coveragePct"] - received, (layout.get("sinrCoveragePct") or 0) - quality)
    shortfall += sum(max(0, r["target"] - (r["rsrp"] or 0)) for r in room_scores if isinstance(r["target"], (int, float)))
    return dict(rsrp=received, sinr=quality, rooms=room_scores, shortfall=shortfall)


def shortlist(options, count):
    if not options:
        return []

    def position(option):
        return (sum(a["x"] for a in option.antennas) / len(option.antennas),
                sum(a["z"] for a in option.antennas) / len(option.antennas))

    remaining = list(options)
    selected = [remaining.pop(0)]
    while remaining and len(selected) < count:
        group = len(selected[-1].antennas) == 1
        pool = [i for i, o in enumerate(remaining) if (len(o.antennas) > 1) == group] or list(range(len(remaining)))
        index = max(pool, key=lambda i: min(hypot(*(a-b for a, b in zip(position(remaining[i]), position(other))))
                                           for other in selected))
        selected.append(remaining.pop(index))
    return selected


def engineering(designer, before, after):
    start, stop = designer.evaluation(before), designer.evaluation(after, trace=True)
    comparison, budgets, runs, changes = [], [], [], []
    first_nodes, _, old_lengths, first_budgets = start
    nodes, children, lengths, results = stop
    cables = after["cables"]
    prior_cables = {e["id"]: e for e in before["cables"]}
    gain = lambda a: designer.gain(a, designer.band)
    for a in designer.local_antennas(after):
        ident = a["id"]
        initial = first_budgets[0]["antennas"].get(ident, {}).get("powerDbm")
        row = results[0]["antennas"].get(ident)
        if not row or gain(a) is None:
            continue
        antenna_gain, power = gain(a), row["powerDbm"]
        comparison.append(dict(id=ident, name=a["name"], gainDbi=antenna_gain, manualDbm=initial, optimizedDbm=power,
                               manualEirpDbm=None if initial is None else initial+antenna_gain, optimizedEirpDbm=power+antenna_gain))
        trace = []
        for step in row["steps"]:
            names = [nodes.get(i, {}).get("name", i) for i in step["id"].split("->")]
            trace.append(dict(step, name=" → ".join(names)))
        budgets.append(dict(id=ident, antenna=a["name"], source=nodes[row["sourceId"]]["name"],
                            powerDbm=power, pathLossDb=row["pathLossDb"], steps=trace))
    for cable in cables:
        a, b = nodes[cable["from"]], nodes[cable["to"]]
        if b["floorId"] != designer.floor:
            continue
        ident = cable["id"]
        pts, estimated = cable_geometry(cable, nodes, designer.heights)
        if cable.get("specifiedLengthM") is not None or designer.catalogue["cables"][cable["cableId"]].get("fixedLengthM"):
            estimated = False
        runs.append(dict(id=ident, **{"from": a["name"], "to": b["name"]}, port=cable.get("port"),
                         cableId=cable["cableId"], metres=lengths[ident], estimated=estimated, points=pts))
        previous = prior_cables.get(ident)
        if cable != previous:
            old = "" if not previous else f"{previous['cableId']}, {old_lengths[ident]:.2f} m"
            changes.append(dict(id=ident, item=f"{a['name']} → {b['name']}", manual=old,
                                optimized=f"{cable['cableId']}, {lengths[ident]:.2f} m"))
    for ident, node in nodes.items():
        if node["floorId"] != designer.floor:
            continue
        previous = first_nodes.get(ident, {})
        if node.get("partId") != previous.get("partId"):
            changes.append(dict(id=ident, item=node["name"], manual=previous.get("partId"), optimized=node.get("partId")))
    return dict(comparison=comparison, engineering=dict(cableRuns=runs, linkBudgets=budgets), changes=changes,
                manual=summary(designer, before, start), optimized=summary(designer, after, stop))


def summary(designer, design, evaluation):
    nodes, children, lengths, _ = evaluation
    catalog = designer.catalogue
    boq = {}

    def add(group, part_id, part, qty, basis, unit="nos"):
        if qty <= 0:
            return
        row = boq.setdefault((group, part_id), dict(group=group, partId=part_id, name=part.get("name", part_id),
                            source=part.get("source", ""), unit=unit, qty=0, basis=[]))
        row["qty"] += qty
        row["basis"].append(basis)

    for node in nodes.values():
        if node["floorId"] != designer.floor:
            continue
        group = "antennas" if node["kind"] == "cellular" else GROUP.get(node.get("dasType"), "sources")
        key = node.get("antennaModelId") or node.get("partId") or node["id"]
        add(group, key, catalog.get(group, {}).get(key, node), 1, node["name"])
        if node.get("terminateUnusedOutputs"):
            used = {e.get("port") for e in children.get(node["id"], [])}
            for port in outputs(node, catalog):
                if port not in used:
                    add("terminations", "das-50ohm-n-25w", {"name": "50 Ω N-male termination, ≥25 W",
                        "source": "Confirm frequency, rating and stock SKU before procurement."}, 1, f"{node['name']} {port}")
    local_length = 0
    for edge in design["cables"]:
        a, b = nodes[edge["from"]], nodes[edge["to"]]
        if b["floorId"] != designer.floor:
            continue
        length = lengths[edge["id"]]
        part = catalog["cables"][edge["cableId"]]
        line = f"{a['name']} → {b['name']} ({length:.2f} m)"
        if a["floorId"] == designer.floor:
            local_length += length
        if part.get("fixedLengthM"):
            add("jumpers", edge["cableId"], part, 1, line)
        else:
            add("cables", edge["cableId"], part, length, line, "m")
        connector = catalog.get("connector")
        if connector:
            add("connectors", connector["id"], connector, number(edge.get("connectors"), 2), line)
    return dict(lengthM=local_length, boq=[dict(row, basis="; ".join(row["basis"]), qty=round(row["qty"], 2)) for row in boq.values()])


def run_das(raw):
    output = Path(raw["output_dir"])
    designer = Design(raw["design"])
    original = designer.original
    action = raw["action"]
    if action != "predict" and raw["design"].get("rfSignalNetwork"):
        raise ValueError("DAS optimisation supports single-feed networks with BTS power per carrier only; "
                         "this network uses radio unit ports or multi-input equipment.")
    if action == "predict":
        from .predict import run

        designer.bands = [designer.band]
        request = prediction_input(designer, original, output, Path(raw["scene_dir"]))
        if not request:
            raise ValueError("No antenna sends the selected carrier.")
        return run(CellularJob.from_dict(request))
    if action == "preview":
        preview = floor_seed(original, designer.floor) if designer.raw.get("freshLayout") else (
            designer.optimize_fixed(original) if designer.local_antennas(original) or not designer.layout else original)
        if designer.layout and not designer.mounts:
            raise ValueError("No supplied antenna mounting point is inside an accessible floor area.")
        if designer.raw.get("freshLayout") and not designer.layout_options(preview):
            raise ValueError("No feasible first branch. Check shaft power, EIRP limits, approved parts and pathways.")
        report = engineering(designer, original, preview)
        notes = []
        if designer.raw.get("freshLayout"):
            notes.append("Run the comparison to generate branches and verify the predicted coverage.")
        elif not designer.routes.segments:
            notes.append("No confirmed cable pathways are available for this floor.")
            if designer.raw.get("reuseManualRoutes"):
                notes.append("The preview uses drawn routes and recorded cable lengths for hardware sizing.")
        if designer.target and any(designer.range_error(row["optimizedEirpDbm"]) > EPS for row in report["comparison"]):
            notes.append("Some antennas remain outside the requested EIRP range.")
        return dict(status="ok", design=preview, notes=notes, **report)

    from .predict import run

    scene = Path(raw["scene_dir"])
    raster_cache = {}
    session = {}
    trial = 0

    def prediction(design, label):
        scratch = output / "trial"
        scratch.mkdir(exist_ok=True)
        request = prediction_input(designer, design, scratch, scene)
        if not request:
            return None
        _write(output / "progress.json", dict(phase=label, step=trial, total=limit))
        result = run(CellularJob.from_dict(request), session)
        floor = next(f for f in result["floors"] if f["floorId"] == designer.floor)
        return result, json.loads((scratch / floor["file"]).read_text(encoding="utf-8"))

    layout = designer.layout
    limit = min(512, max(1, int(layout.get("trialBudget", 128))))
    design = designer.raw.get("seed") or original
    manual = prediction(original, "Manual prediction")
    current = manual if design == original else prediction(design, "Preview prediction")
    changes = []
    score = coverage(designer, layout, current[1], raster_cache) if layout and current else None
    if layout:
        for refine in (False, True):
            for _ in designer.mounts:
                if trial >= limit or (score and score["shortfall"] <= EPS):
                    break
                winner = None
                for candidate in shortlist(designer.layout_options(design, refine), min(8, limit-trial)):
                    trial += 1
                    result = prediction(candidate.design, f"Predicting layout {trial}")
                    candidate_score = coverage(designer, layout, result[1], raster_cache)
                    if score and (candidate_score["shortfall"] > score["shortfall"] + EPS or (
                        abs(candidate_score["shortfall"] - score["shortfall"]) <= EPS and
                        candidate_score["rsrp"] <= score["rsrp"] + EPS and candidate_score["sinr"] <= score["sinr"] + EPS)):
                        continue
                    winner, score = (candidate, result), candidate_score
                if not winner:
                    break
                chosen, current = winner
                design = chosen.design
                changes.append(chosen.label)
    if not current:
        raise ValueError("The optimizer did not find a layout to predict.")
    if manual is None:
        blank = deepcopy(current[1])
        for key in ("bestDbm", "bestSinrDb", "bestApIndex"):
            blank[key] = [[None for _ in row] for row in blank[key]]
        manual = current[0], blank
    (output / "maps").mkdir(exist_ok=True)
    for label, data in (("manual", manual), ("optimized", current)):
        _write(output / "maps" / f"{label}.json", data[1])
    search = None if not layout else dict(changes=changes, trials=trial, score=score,
        outcome="target-met" if score and score["shortfall"] <= EPS else "trial-limit" if trial >= limit else "target-unmet")
    return dict(status="ok", design=design, search=search, manualPrediction=dict(result=manual[0], file="manual.json"),
                optimizedPrediction=dict(result=current[0], file="optimized.json"), **engineering(designer, original, design))
