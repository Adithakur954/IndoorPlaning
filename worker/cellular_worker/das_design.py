"""Backend topology search. Sionna only scores electrically feasible designs."""
from dataclasses import dataclass
from itertools import product
from math import hypot, isfinite
import re

from .das_network import (EPS, GROUP, band_compatible, cable_geometry, cable_length, cable_loss,
                          network_index, number, outputs, port_loss, power_trace, source_power)
from .das_routes import FloorRoutes, inside, xy


def allowed(policy, group, part_id):
    return policy.get("mode") != "approved" or part_id in policy.get(group, [])


def snapshot(sources, cables):
    return dict(sources=sources, cables=cables)


def update(design, *, sources=None, cables=None):
    return snapshot(design["sources"] if sources is None else sources, design["cables"] if cables is None else cables)


def floor_seed(design, floor):
    keep = {n["id"] for n in design["sources"] if n.get("floorId") != floor or n.get("locked") or
            n.get("dasType") in {"source", "riser"} or n["kind"] not in {"cellular", "das"}}
    parents = {c["to"]: c["from"] for c in design["cables"]}
    for c in design["cables"]:
        if c.get("locked"):
            keep.update((c["from"], c["to"]))
    pending = list(keep)
    while pending:
        parent = parents.get(pending.pop())
        if parent and parent not in keep:
            pending.append(parent)
            keep.add(parent)
    return snapshot([n for n in design["sources"] if n["id"] in keep],
                    [c for c in design["cables"] if c["from"] in keep and c["to"] in keep])


@dataclass
class Option:
    design: dict
    label: str
    antennas: tuple = ()
    metres: float = 0
    parts: int = 0
    increase: float = 0


class Design:
    def __init__(self, request):
        self.raw = request
        self.floor = request["floorId"]
        self.catalogue = request["catalogue"]
        self.profile = request["profile"]
        self.band = self.profile["carrier"]
        self.policy = request.get("policy") or {}
        self.original = request["network"]
        self.layout = request.get("layout") or {}
        self.target = request.get("target")
        self.routes = FloorRoutes(request.get("geometry", {}), self.floor)
        self.heights = {f["id"]: number(f.get("elevation")) for f in request["floors"]}
        self.sectors = {s["id"]: s for s in request["sectors"]}
        self.default_sector = next(iter(self.sectors))
        self.sector = self.layout.get("sectorId", self.default_sector)
        primary_sectors = request.get("carrierSectors")
        if self.layout and (self.sector not in self.sectors or
                            primary_sectors is not None and self.sector not in primary_sectors):
            raise ValueError("Choose a sector that sends the selected carrier.")
        self.models = self.catalogue["antennas"]
        self.bands = [self.band, *[b for b in request.get("carriers", []) if b["id"] != self.band["id"] and
            (not self.layout or b.get("sectorIds") is None or self.sector in b["sectorIds"]) and
            any(n.get("dasType") == "source" and source_power(n, b) is not None for n in self.original["sources"])]]
        self.mounts = [dict(p, floorId=self.floor) for p in self.layout.get("mounts", [])]
        self.sites = [dict(p, floorId=self.floor) for p in self.layout.get("equipmentMounts", [])]
        self.sites += [n for n in request.get("equipmentRooms", []) if n.get("floorId") == self.floor and n.get("status") == "confirmed"]
        self.mounts = [p for p in self.mounts if self.routes.mount_allowed(p)]
        self.sites = [p for p in self.sites if self.routes.mount_allowed(p)]
        self.parts = {kind: [p for p in self.catalogue[group].values()
                      if allowed(self.policy, group, p["id"]) and self.passive_compatible(p)]
                      for kind, group in (("splitter", "splitters"), ("coupler", "couplers"))}
        self.wires = [p for p in self.catalogue["cables"].values()
                      if allowed(self.policy, "cables", p["id"]) and self.cable_compatible(p)]
        self.jumpers = [p for p in self.wires if p.get("fixedLengthM")]
        self.drops = [p for p in self.wires if not p.get("fixedLengthM")]

    def passive_compatible(self, part):
        connector = part.get("connector")
        compatible = (bool(re.fullmatch(r"(?:type[ -]?)?n(?:[ -]?(?:type|female|f|jack))*", connector.strip(), re.I))
                      if connector else part.get("connectorFamily") == "N")
        return compatible and number(part.get("maxPowerW")) > 0 and all(band_compatible(part, b, True) for b in self.bands)

    def cable_compatible(self, part):
        try:
            for band in self.bands:
                cable_loss(dict(cableId=part["id"]), 1, self.catalogue, band)
            return True
        except ValueError:
            return False

    def local_antennas(self, design):
        return [a for a in design["sources"] if a.get("kind") == "cellular" and a["floorId"] == self.floor]

    def gain(self, antenna, band):
        model = antenna.get("antennaModelId")
        return self.raw.get("gains", {}).get(band["id"], {}).get(model)

    def evaluation(self, design, *, trace=False):
        nodes, children = network_index(design["sources"], design["cables"])
        lengths = {e["id"]: cable_length(e, nodes, self.heights, self.catalogue) for e in design["cables"]}
        budgets = [power_trace(nodes, children, lengths, self.catalogue, band, trace=trace) for band in self.bands]
        return nodes, children, lengths, budgets

    def range_error(self, eirp):
        return max(0, self.target["min"] - eirp, eirp - self.target["max"]) if self.target else 0

    def viable(self, candidate, baseline, changed=(), fixed=False):
        try:
            nodes, children, _, budgets = result = self.evaluation(candidate)
        except ValueError:
            return None
        previous = baseline[3]
        watts, old_watts, terminations = {}, {}, {}
        for index, band in enumerate(self.bands):
            budget, old = budgets[index], previous[index]
            for ident, total in budget["inputs"].items():
                watts[ident] = watts.get(ident, 0) + 10 ** ((total - 30) / 10)
                prev = old["inputs"].get(ident)
                if prev is not None:
                    old_watts[ident] = old_watts.get(ident, 0) + 10 ** ((prev - 30) / 10)
                node = nodes[ident]
                if node.get("terminateUnusedOutputs"):
                    assigned = [e.get("port") for e in children.get(ident, [])]
                    ports = outputs(node, self.catalogue)
                    if len(set(assigned)) != len(assigned) or any(p not in ports for p in assigned):
                        return None
                    part = self.catalogue[GROUP[node["dasType"]]][node["partId"]]
                    for port in ports:
                        cap = part.get("maxOutputPowerW") if port in assigned else 25
                        if cap is None:
                            continue
                        try:
                            power = 10 ** ((total - port_loss(node, port, self.catalogue, band) - 30) / 10)
                        except ValueError:
                            return None
                        key = ident, port
                        terminations[key] = terminations.get(key, 0) + power
                        if terminations[key] > cap + EPS:
                            return None
            for ident in changed:
                feed = budget["antennas"].get(ident)
                gain = self.gain(nodes[ident], band)
                if not feed or gain is None or source_power(nodes[feed["sourceId"]], band) is None:
                    return None
                if index == 0 and self.range_error(feed["powerDbm"] + gain) > EPS:
                    return None
            for ident, before in old["antennas"].items():
                if ident in changed:
                    continue
                after = budget["antennas"].get(ident)
                if not after or before["sourceId"] != after["sourceId"]:
                    return None
                delta = abs(before["powerDbm"] - after["powerDbm"])
                if delta <= EPS:
                    continue
                antenna = nodes[ident]
                if antenna["floorId"] != self.floor or antenna.get("locked"):
                    return None
                gain = self.gain(antenna, band)
                if (index != 0 or not self.target) and (delta > 1 + EPS or (not fixed and not self.target)):
                    return None
                if index == 0 and self.target and not fixed and (gain is None or
                    self.range_error(after["powerDbm"] + gain) > self.range_error(before["powerDbm"] + gain) + EPS):
                    return None
        for ident, rating in budgets[0]["ratings"].items():
            if watts[ident] > rating + EPS and (watts[ident] > old_watts.get(ident, 0) + EPS or
                nodes[ident].get("partId") != baseline[0].get(ident, {}).get("partId")):
                return None
        return result

    def cable(self, part, start, end, port, route, identity):
        return dict(id=identity, cableId=part["id"], **{"from": start["id"], "to": end["id"]},
                    points=route, port=port, connectors=0 if part.get("fixedLengthM") else 2,
                    optimizedRoute="confirmed", extraM=0)

    def passive(self, design, part, kind, site, feeder, identity):
        count = sum(n.get("dasType") == kind and n["floorId"] == self.floor for n in design["sources"])
        return dict(id=identity, floorId=self.floor, x=site["x"], z=site["z"], kind="das", dasType=kind,
                    partId=part["id"], sectorId=self.sector, terminateUnusedOutputs=True,
                    name=f"{'CP' if kind == 'coupler' else 'SP'}{count + 1}",
                    optimizedMount=f"{site['x']},{site['z']}", heightM=site.get("heightM", feeder.get("heightM", 3)))

    def fixture_antenna(self, design, point, index):
        reference = next((a for a in self.local_antennas(design) if a.get("sectorId") == self.sector), {})
        ids = [reference.get("antennaModelId"), self.raw.get("defaultModel"), *self.policy.get("antennas", [])]
        model = next((m for m in ids if m and allowed(self.policy, "antennas", m) and
                      all(self.gain({"antennaModelId": m}, band) is not None for band in self.bands)), None)
        if not model:
            return None
        x, z = xy(point)
        return dict(x=x, z=z, id=f"das-opt-antenna-{self.floor}-{x:g}-{z:g}", floorId=self.floor, kind="cellular",
                    name=f"A{index} (proposed)", antennaModelId=model, sectorId=self.sector, optimizedAntenna=True,
                    mount=reference.get("mount") or ("wall" if self.models[model].get("type") == "panel" else "ceiling"),
                    heightM=reference.get("heightM", 3), azimuthDeg=reference.get("azimuthDeg", 0),
                    downtiltDeg=reference.get("downtiltDeg", 0))

    def wire_budget(self, edge, nodes):
        length = cable_length(edge, nodes, self.heights, self.catalogue)
        return length, sum(cable_loss(edge, length, self.catalogue, self.band))

    def feasible_wires(self, parts, start, end, port, route, identity, nodes):
        for part in parts:
            edge = self.cable(part, start, end, port, route, identity)
            length, loss = self.wire_budget(edge, nodes)
            if part.get("fixedLengthM"):
                points, _ = cable_geometry(edge, nodes, self.heights)
                required = sum((sum((a[k]-b[k])**2 for k in ("x", "y", "z")))**.5 for a, b in zip(points, points[1:]))
                if required > length + EPS:
                    continue
            yield edge, length, loss

    def optimize_fixed(self, design):
        baseline = self.evaluation(design)
        nodes, children, _, budgets = baseline
        antennas = [a for a in self.local_antennas(design) if a["id"] in budgets[0]["antennas"]]
        if not antennas:
            raise ValueError("Connect the floor antennas to the BTS, or select new antenna mounting points.")
        for band, budget in zip(self.bands, budgets):
            for a in antennas:
                feed = budget["antennas"].get(a["id"])
                if not feed or source_power(nodes[feed["sourceId"]], band) is None or self.gain(a, band) is None:
                    raise ValueError(f"{a['name']}: the feed power or antenna gain at {band['freqMHz']} MHz is missing.")
        edges = [e for e in design["cables"] if nodes[e["from"]]["floorId"] == self.floor and
                 nodes[e["to"]]["floorId"] == self.floor]
        wire_ids = {e["id"] for e in edges}
        known = {e["id"]: self.routes.route(nodes[e["from"]], nodes[e["to"]]) for e in edges if not e.get("locked")}
        mutable = {e["id"] for e in edges if not e.get("locked") and
                   (known[e["id"]] is not None or self.raw.get("reuseManualRoutes"))}

        def score(evaluation):
            _, _, lengths, states = evaluation
            dbm = states[0]["antennas"]
            return (sum(self.range_error(dbm[a["id"]]["powerDbm"] + self.gain(a, self.band))**2 for a in antennas),
                    sum(lengths[k] for k in wire_ids),
                    sum(abs(dbm[a["id"]]["powerDbm"] - budgets[0]["antennas"][a["id"]]["powerDbm"]) for a in antennas))

        def better(candidate, current):
            return next((x < y for x, y in zip(candidate, current) if abs(x-y) > EPS), False)

        best, current = score(baseline), design
        for _ in range(4):
            start = current
            for old in edges:
                if old["id"] not in mutable:
                    continue
                edge = next(e for e in current["cables"] if e["id"] == old["id"])
                if self.catalogue["cables"][edge["cableId"]].get("fixedLengthM"):
                    continue
                for part, reroute in product(self.drops, (False, True)):
                    route = known[old["id"]]
                    if reroute and (route is None or edge.get("optimizedRoute") == "confirmed"):
                        continue
                    if not reroute and part["id"] == edge["cableId"]:
                        continue
                    changed = dict(edge, cableId=part["id"])
                    if reroute:
                        changed.update(points=route, optimizedRoute="confirmed")
                        changed.pop("specifiedLengthM", None)
                    candidate = update(current, cables=[changed if e["id"] == old["id"] else e for e in current["cables"]])
                    checked = self.viable(candidate, baseline, fixed=True)
                    if checked and better(value := score(checked), best):
                        current, best = candidate, value
            for node in nodes.values():
                if node["floorId"] != self.floor or node.get("locked") or node.get("dasType") not in self.parts:
                    continue
                outgoing = children.get(node["id"], [])
                if not outgoing or any(e["id"] not in mutable for e in outgoing):
                    continue
                for kind, parts in self.parts.items():
                    for part in parts:
                        new = dict(node, dasType=kind, partId=part["id"])
                        ports = outputs(new, self.catalogue)
                        if len(ports) < len(outgoing):
                            continue
                        options = [ports, ports[::-1]] if kind == "coupler" else [ports]
                        for ordering in options:
                            port_for = {e["id"]: port for e, port in zip(outgoing, ordering)}
                            candidate = update(
                                current,
                                sources=[new if n["id"] == node["id"] else n for n in current["sources"]],
                                cables=[dict(e, port=port_for[e["id"]]) if e["id"] in port_for else e for e in current["cables"]],
                            )
                            checked = self.viable(candidate, baseline, fixed=True)
                            if checked and better(value := score(checked), best):
                                current, best = candidate, value
            if current is start:
                break
        return current

    def feeders(self, nodes, children, baseline):
        assigned = {}
        for ident, feed in baseline["antennas"].items():
            assigned.setdefault(feed["sourceId"], set()).add(nodes[ident].get("sectorId") or self.default_sector)
        parents = {e["to"]: n for n, edges in children.items() for e in edges}
        for node in nodes.values():
            if node["floorId"] != self.floor or node["kind"] != "das" or node.get("locked") or node["id"] not in baseline["inputs"]:
                continue
            root = node["id"]
            while root in parents:
                root = parents[root]
            sectors = assigned.get(root, set())
            sector = node.get("sectorId") or nodes[root].get("sectorId") or (
                next(iter(sectors)) if len(sectors) == 1 else self.default_sector if len(self.sectors) == 1 else None)
            if sector == self.sector:
                yield node

    def available_ports(self, node, edges):
        ports = outputs(node, self.catalogue, len(edges))
        if node.get("dasType") == "source" and not node.get("outputCount"):
            ports = ports[:1]
        used = {e["port"] for e in edges if e.get("port") in ports}
        count = len(edges) - len(used)
        return [p for p in ports if p not in used][count:]

    def start_branch(self, node, port, site, design, nodes, identity, kind, part):
        points = self.routes.route(node, site)
        if points is None or node.get("dasType") == "combiner":
            return
        passive = self.passive(design, part, kind, site, node, identity)
        local = dict(nodes, **{identity: passive})
        wires = self.jumpers if hypot(node["x"]-site["x"], node["z"]-site["z"]) <= .001 else self.drops
        for edge, length, loss in self.feasible_wires(wires, node, passive, port, points, f"{identity}-feed", local):
            yield passive, edge, length, loss

    def rated_drops(self, node, port, antennas, nodes, input_dbm):
        output = input_dbm - port_loss(node, port, self.catalogue, self.band)
        for antenna in antennas:
            route = self.routes.route(node, antenna)
            if route is None:
                continue
            gain = self.gain(antenna, self.band)
            options = []
            for edge, metres, loss in self.feasible_wires(
                self.drops, node, antenna, port, route, f"das-opt-cable-{antenna['id']}", nodes
            ):
                eirp = output - loss + gain
                if self.range_error(eirp) <= EPS:
                    middle = (self.target["min"] + self.target["max"]) / 2 if self.target else eirp
                    options.append((abs(eirp-middle), antenna, edge, metres))
            if options:
                yield min(options, key=lambda item: item[0])[1:]

    def layout_options(self, design, refine=False):
        baseline = self.evaluation(design)
        nodes, children, _, budgets = baseline
        antennas = self.local_antennas(design)
        feeders = list(self.feeders(nodes, children, budgets[0]))
        present = set(nodes)
        pending = [self.fixture_antenna(design, p, len(antennas)+1) for p in self.mounts
                   if all(hypot(p["x"]-a["x"], p["z"]-a["z"]) >= 1 for a in antennas)]
        pending = [a for a in pending if a and a["id"] not in present]
        options = {}

        def offer(option, changed=()):
            key = tuple(sorted((a["id"], a["x"], a["z"]) for a in option.antennas))
            if option.increase:
                key += (option.label,)
            priority = (option.parts, option.metres)
            old = options.get(key)
            if old and priority >= (old.parts, old.metres):
                return
            if self.viable(option.design, baseline, changed):
                options[key] = option

        if refine:
            self.refine(design, baseline, antennas, offer)
            return sorted(options.values(), key=lambda o: (-o.increase, o.parts, o.metres))
        sites = [*self.sites, *[n for n in feeders if n.get("dasType") == "riser" and self.layout.get("allowShaftEquipment")]]
        sites = list({xy(p): p for p in sites}.values())
        rays = dict(nodes)
        rays.update({a["id"]: a for a in pending})
        for feeder in feeders:
            for port in self.available_ports(feeder, children.get(feeder["id"], [])):
                power = budgets[0]["inputs"][feeder["id"]]
                for antenna, edge, metres in self.rated_drops(feeder, port, pending, rays, power):
                    candidate = snapshot([*design["sources"], antenna], [*design["cables"], edge])
                    offer(Option(candidate, f"Connect {antenna['name']} to {feeder['name']}", (antenna,), metres), (antenna["id"],))
                if not self.target:
                    continue
                input_dbm = power - port_loss(feeder, port, self.catalogue, self.band)
                for site in sites:
                    count = sum(bool(n.get("terminateUnusedOutputs")) and xy(n) == xy(site) for n in nodes.values())
                    if count >= site.get("maxParts", float("inf")):
                        continue
                    for kind, parts in self.parts.items():
                        for part in parts:
                            ident = f"das-opt-branch-{feeder['id']}-{port}"
                            if ident in present:
                                continue
                            for passive, lead, lead_m, lead_loss in self.start_branch(
                                feeder, port, site, design, rays, ident, kind, part
                            ):
                                local = dict(rays, **{ident: passive})
                                self.offer_outputs(design, passive, [passive], [lead], lead_m, input_dbm-lead_loss,
                                                   pending, local, offer)
                                if kind != "coupler" or count + 2 > site.get("maxParts", float("inf")):
                                    continue
                                for splitter in self.parts["splitter"]:
                                    for split, jumper, jump_m, jump_loss in self.start_branch(
                                        passive, "tap", site, design, local, f"{ident}-split", "splitter", splitter
                                    ):
                                        split_input = input_dbm-lead_loss-port_loss(passive, "tap", self.catalogue, self.band)-jump_loss
                                        self.offer_outputs(design, split, [passive, split], [lead, jumper], lead_m+jump_m,
                                                           split_input, pending, dict(local, **{split["id"]: split}), offer, grouped=True)
            if self.target and self.layout.get("allowMove"):
                self.branch_existing(design, feeder, children.get(feeder["id"], []), budgets[0]["inputs"][feeder["id"]],
                                     pending, sites, rays, offer)
        return sorted(options.values(), key=lambda o: (o.parts, o.metres))

    def branch_existing(self, design, feeder, edges, power, pending, sites, nodes, offer):
        ports = outputs(feeder, self.catalogue, len(edges))
        for index, edge in enumerate(edges):
            end = nodes[edge["to"]]
            if edge.get("locked") or end.get("locked") or end["floorId"] != self.floor:
                continue
            assigned = edge.get("port") or ("through" if feeder["dasType"] == "coupler" else ports[index])
            for site_index, site in enumerate(sites):
                same = hypot(site["x"]-feeder["x"], site["z"]-feeder["z"]) <= .001
                reroute = None if same else self.routes.route(site, end)
                if not same and (reroute is None or self.catalogue["cables"][edge["cableId"]].get("fixedLengthM") or
                                 not allowed(self.policy, "cables", edge["cableId"])):
                    continue
                existing = sum(n.get("optimizedMount") and xy(n) == xy(site) for n in nodes.values()
                               if n.get("optimizedMount"))
                if existing >= site.get("maxParts", float("inf")):
                    continue
                for kind, parts in self.parts.items():
                    for part in parts:
                        ident = f"{edge['id']}-branch-{site_index}"
                        if ident in nodes:
                            continue
                        for passive, lead, lead_m, lead_loss in self.start_branch(
                            feeder, assigned, site, design, nodes, ident, kind, part
                        ):
                            local = dict(nodes, **{ident: passive})
                            distributor_ports = outputs(passive, self.catalogue)
                            input_dbm = power-port_loss(feeder, assigned, self.catalogue, self.band)-lead_loss
                            for port in distributor_ports:
                                original_port = next((p for p in distributor_ports if p != port), None)
                                if original_port is None:
                                    continue
                                continued = dict(edge, **{"from": ident}, port=original_port)
                                if not same:
                                    continued.update(points=reroute, optimizedRoute="confirmed")
                                    continued.pop("specifiedLengthM", None)
                                for antenna, drop, length in self.rated_drops(passive, port, pending, local, input_dbm):
                                    candidate = snapshot([*design["sources"], passive, antenna],
                                        [*(continued if c["id"] == edge["id"] else c for c in design["cables"]), lead, drop])
                                    offer(Option(candidate, f"Insert {part['name']} to feed {antenna['name']}",
                                                 (antenna,), length+lead_m, 1), (antenna["id"],))

    def offer_outputs(self, design, distributor, parts, trunk, metres, power, pending, nodes, offer, grouped=False):
        ports = outputs(distributor, self.catalogue)
        drop_options = [sorted(self.rated_drops(distributor, p, pending, nodes, power), key=lambda d: d[2]) for p in ports]

        def assemble(drops):
            added = tuple(dict(a, name=f"A{len(self.local_antennas(design)) + i + 1} (proposed)")
                          for i, (a, _, _) in enumerate(drops))
            updated = snapshot([*design["sources"], *parts, *added],
                               [*design["cables"], *trunk, *(edge for _, edge, _ in drops)])
            labels = [self.catalogue[GROUP[p["dasType"]]][p["partId"]]["name"] for p in parts]
            offer(Option(updated, " → ".join(labels) + f" feeds {len(added)} antenna(s)", added,
                         metres + sum(m for _, _, m in drops), len(parts)), tuple(a["id"] for a in added))

        if not grouped:
            for alternatives in drop_options:
                for drop in alternatives:
                    assemble([drop])
        if distributor["dasType"] != "splitter":
            return
        for first in drop_options[0][:6]:
            drops = [first]
            for alternatives in drop_options[1:]:
                chosen = next((item for item in alternatives if all(
                    hypot(item[0]["x"]-a["x"], item[0]["z"]-a["z"]) >= 1 for a, _, _ in drops)), None)
                if chosen:
                    drops.append(chosen)
            if len(drops) > 1:
                assemble(drops)

    def refine(self, design, baseline, antennas, offer):
        nodes, children, _, budgets = baseline
        incoming = {e["to"]: e for e in design["cables"]}
        for a in antennas:
            if a.get("locked") or (not a.get("optimizedAntenna") and not self.layout.get("allowMove")):
                continue
            cable = incoming.get(a["id"])
            if not cable or cable.get("locked") or not allowed(self.policy, "cables", cable["cableId"]):
                continue
            for p in self.mounts:
                if any(hypot(p["x"]-b["x"], p["z"]-b["z"]) < 1 for b in antennas):
                    continue
                moved = dict(a, **p)
                points = self.routes.route(nodes[cable["from"]], moved)
                if points is None or self.catalogue["cables"][cable["cableId"]].get("fixedLengthM"):
                    continue
                routed = dict(cable, points=points, optimizedRoute="confirmed")
                routed.pop("specifiedLengthM", None)
                candidate = snapshot([moved if n["id"] == a["id"] else n for n in design["sources"]],
                                     [routed if e["id"] == cable["id"] else e for e in design["cables"]])
                offer(Option(candidate, f"Move {a['name']}", (moved,)), (a["id"],))
            if a.get("optimizedAntenna"):
                for part in self.drops:
                    if part["id"] == cable["cableId"]:
                        continue
                    changed = dict(cable, cableId=part["id"])
                    candidate = update(design, cables=[changed if e["id"] == cable["id"] else e for e in design["cables"]])
                    checked = self.viable(candidate, baseline)
                    if checked:
                        before = budgets[0]["antennas"][a["id"]]["powerDbm"]
                        after = checked[3][0]["antennas"][a["id"]]["powerDbm"]
                        if after - before > EPS:
                            offer(Option(candidate, f"Rebalance {a['name']} using {part['name']}", (a,), increase=after-before))
