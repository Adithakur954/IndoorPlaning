"""Passive DAS power and cable geometry shared by backend design jobs."""
from collections import defaultdict
from math import dist, hypot, isfinite, log, log10


GROUP = {"splitter": "splitters", "coupler": "couplers", "combiner": "inline", "riser": "risers"}
EPS = 1e-6


def number(value, default=0.0):
    try:
        value = float(value)
        return value if isfinite(value) else default
    except (ValueError, TypeError):
        return default


def source_power(node, band, default=None):
    return number((node.get("powerDbm") or {}).get(band["id"]), number(node.get("defaultPowerDbm"), default))


def interpolate(rows, frequency):
    table = sorted((r["freqMHz"], r["loss"]) for r in rows)
    if not table or not table[0][0] <= frequency <= table[-1][0]:
        raise ValueError(f"no catalogue data at {frequency:g} MHz")
    for (left, x), (right, y) in zip(table, table[1:]):
        if left <= frequency <= right and right > left:
            return x + (y - x) * (log(frequency) - log(left)) / (log(right) - log(left))
    return table[-1][1]


def band_compatible(part, band, required=False):
    low = part.get("freqMinMHz", part.get("fromMHz"))
    high = part.get("freqMaxMHz", part.get("toMHz"))
    frequency = band["freqMHz"]
    return (not required or (low is not None and high is not None)) and (
        low is None or low <= frequency) and (high is None or frequency <= high)


def outputs(node, catalogue, used=0):
    kind = node.get("dasType")
    if kind == "coupler":
        return ["through", "tap"]
    if kind == "splitter":
        count = catalogue["splitters"][node["partId"]]["ways"]
    elif kind == "source":
        count = node.get("outputCount", max(1, used))
    elif kind == "combiner":
        count = catalogue["inline"][node["partId"]].get("outputs", 1)
        if count == 1:
            return ["out"]
    else:
        return ["out"]
    return [f"out{i + 1}" for i in range(count)]


def port_loss(node, port, catalogue, band):
    kind = node.get("dasType")
    if kind not in GROUP:
        return 0
    part = catalogue[GROUP[kind]].get(node.get("partId"))
    if not part and kind == "riser":
        return 0
    if not part:
        raise ValueError(f"{node.get('name', node['id'])}: missing catalogue part")
    if not band_compatible(part, band):
        raise ValueError(f"{part.get('name')}: incompatible carrier {band['freqMHz']:g} MHz")
    if "portLosses" in part:
        value = part["portLosses"].get("in", {}).get(port)
        return interpolate(value, band["freqMHz"]) if isinstance(value, list) else _validated_loss(value)
    if kind == "coupler":
        if port == "tap":
            return part.get("tapLossDb", part["couplingDb"] + part.get("excessLossDb", 0))
        if port == "through":
            return part.get("throughLossDb", -10 * log10(1 - 10 ** (-part["couplingDb"] / 10)) + part.get("excessLossDb", 0))
        raise ValueError("Coupler outputs must use tap or through")
    if kind == "splitter":
        return 10 * log10(part["ways"]) + part.get("excessLossDb", part.get("insertionLossDb", 0))
    return part.get("lossDb", 0)


def _validated_loss(value):
    if not isinstance(value, (int, float)) or not isfinite(value) or value < 0:
        raise ValueError("missing or invalid loss for the selected part port")
    return value


def cable_geometry(edge, nodes, elevations):
    first, last = (nodes[edge[k]] for k in ("from", "to"))
    bends = edge.get("points") or []
    first_height = number(first.get("heightM"), None)
    last_height = number(last.get("heightM"), None)
    bend_heights = [number(p.get("heightM"), None) for p in bends]
    route_height = number(edge.get("routeHeightM"), None)
    estimated = route_height is None and (not bends or any(h is None for h in bend_heights))
    if route_height is None:
        route_height = next((h for h in bend_heights if h is not None), first_height)
    if route_height is None:
        route_height = 2.7

    def connector(node, port):
        c = (node.get("connectors") or {}).get(port) or {}
        return [number(c.get(k)) for k in ("dx", "dyM", "dz")]

    dx, dy, dz = connector(first, edge.get("port") or "out1")
    start = (first["x"] + dx, first["z"] + dz, first["floorId"])
    start_height = (first_height if first_height is not None else 2.7) + dy
    dx, dy, dz = connector(last, "ant" if last["kind"] == "cellular" else "in")
    end = (last["x"] + dx, last["z"] + dz, last["floorId"])
    end_height = (last_height if last_height is not None else 2.7) + dy
    points = []

    def append(point, height):
        x, z, floor = point
        points.append(dict(x=x, y=elevations.get(floor, 0) + height, z=z, floorId=floor))

    append(start, start_height)
    if abs(route_height - start_height) > 1e-9:
        append(start, route_height)
    path = [(p["x"], p["z"], p.get("floorId") or first["floorId"]) for p in bends]
    for point, height in zip([*path, end], [*bend_heights, None]):
        height = route_height if height is None else height
        previous = points[-1]
        if previous["floorId"] != point[2] and hypot(previous["x"] - point[0], previous["z"] - point[1]) > EPS:
            append((previous["x"], previous["z"], point[2]), height)
            estimated = True
        append(point, height)
    if abs(end_height - route_height) > 1e-9 or last_height is None:
        append(end, end_height)
    return points, estimated or first_height is None or last_height is None


def cable_length(edge, nodes, elevations, catalogue):
    specified = edge.get("specifiedLengthM")
    if isinstance(specified, (int, float)) and specified >= 0:
        return specified
    fixed = catalogue["cables"].get(edge.get("cableId"), {}).get("fixedLengthM")
    extra = number(edge.get("extraM"))
    if fixed:
        return fixed + extra
    points, _ = cable_geometry(edge, nodes, elevations)
    return extra + sum(dist([a[k] for k in ("x", "y", "z")], [b[k] for k in ("x", "y", "z")])
                       for a, b in zip(points, points[1:]))


def cable_loss(edge, length, catalogue, band):
    part = catalogue["cables"].get(edge.get("cableId") or "1/2")
    if not part:
        raise ValueError(f"unknown cable {edge.get('cableId')}")
    return (interpolate(part["lossDbPer100m"], band["freqMHz"]) * length / 100,
            number(edge.get("connectors"), 2) * catalogue.get("connector", {}).get("lossDb", 0))


def network_index(sources, cables):
    nodes = {n["id"]: n for n in sources if n.get("kind") in {"das", "cellular"}}
    child = defaultdict(list)
    for cable in cables:
        if cable["from"] not in nodes or cable["to"] not in nodes:
            raise ValueError("A cable has an unknown endpoint")
        child[cable["from"]].append(cable)
    return nodes, child


def power_trace(nodes, children, lengths, catalogue, band, *, trace=True):
    readings, antennas, ratings = {}, {}, {}
    for root in nodes.values():
        if root.get("dasType") != "source":
            continue
        source = source_power(root, band, 43)
        pending = [(root, source, None, None)]
        while pending:
            node, power, steps, source_port = pending.pop()
            ident = node["id"]
            if ident in readings:
                raise ValueError(f"{node.get('name', ident)} has multiple RF feeds or a loop")
            readings[ident] = power
            edges = children.get(ident, [])
            if node["kind"] == "cellular":
                if edges:
                    raise ValueError("Antennas cannot feed another part")
                chain = []
                while steps is not None:
                    step, steps = steps
                    chain.append(step)
                antennas[ident] = dict(powerDbm=power, pathLossDb=source-power, sourceId=root["id"],
                                       sourcePowerDbm=source, sourcePort=source_port,
                                       sourcePowerEstimated=source_power(root, band) is None, steps=chain[::-1])
                continue
            ports = outputs(node, catalogue, len(edges))
            if len(edges) > len(ports):
                raise ValueError(f"{node.get('name', ident)} has more cables than output ports")
            part = catalogue.get(GROUP.get(node.get("dasType")), {}).get(node.get("partId"), {})
            if part.get("maxPowerW") is not None:
                ratings[ident] = part["maxPowerW"]
            for index, edge in reversed(list(enumerate(edges))):
                port = edge.get("port") or ("through" if node.get("dasType") == "coupler" else ports[index])
                loss = port_loss(node, port, catalogue, band)
                outgoing = power - loss
                wire, connector = cable_loss(edge, lengths[edge["id"]], catalogue, band)
                pieces = steps
                if trace:
                    if part:
                        pieces = dict(kind=node.get("dasType"), id=ident, inputPort="in", port=port, lossDb=loss,
                                      powerAfterDbm=outgoing), pieces
                    name = f"{edge['from']}->{edge['to']}"
                    pieces = dict(kind="cable", id=name, edgeId=edge["id"], port=port, cableId=edge.get("cableId"), lengthM=lengths[edge["id"]],
                                  lossDb=wire, powerAfterDbm=outgoing-wire), pieces
                    if connector:
                        pieces = dict(kind="connectors", id=name, edgeId=edge["id"], lossDb=connector,
                                      powerAfterDbm=outgoing-wire-connector), pieces
                pending.append((nodes[edge["to"]], outgoing-wire-connector, pieces, source_port or port))
    return dict(antennas=antennas, inputs=readings, ratings=ratings)


def live_budget(raw):
    band, catalogue = raw["carrier"], raw["catalogue"]
    nodes, children = network_index(raw["network"]["sources"], raw["network"]["cables"])
    levels = {f["id"]: number(f.get("elevation")) for f in raw["floors"]}
    lengths, cables, warnings, errors = {}, {}, [], []
    for edge in raw["network"]["cables"]:
        ident = edge["id"]
        length = cable_length(edge, nodes, levels, catalogue)
        lengths[ident] = length
        _, estimated = cable_geometry(edge, nodes, levels)
        part = catalogue["cables"].get(edge.get("cableId"), {})
        estimated = estimated and edge.get("specifiedLengthM") is None and not part.get("fixedLengthM")
        entry = dict(lengthM=length, estimated=estimated)
        cables[ident] = entry
        if estimated:
            warnings.append(f"{nodes[edge['to']]['name']}: estimated cable route height")
        if band:
            try:
                wire, connectors = cable_loss(edge, length, catalogue, band)
                entry.update(cableDb=wire, connectorsDb=connectors, totalDb=wire + connectors)
            except ValueError as error:
                entry["error"] = str(error)
    antennas, inputs, ratings = {}, {}, {}
    if band:
        try:
            result = power_trace(nodes, children, lengths, catalogue, band)
            antennas, inputs = result["antennas"], result["inputs"]
            ratings = result["ratings"]
            for ident, rating in ratings.items():
                if rating > 0 and inputs[ident] > 30 + 10 * log10(rating):
                    warnings.append(f"{nodes[ident]['name']}: input power exceeds the catalogue rating")
        except ValueError as error:
            errors.append(str(error))
    return dict(antennas=antennas, nodeInputDbm=inputs, ratingsW=ratings, cables=cables, warnings=warnings, errors=errors)
