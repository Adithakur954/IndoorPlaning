"""Approved floor routing. Only explicit junctions connect separate trays."""
from collections import defaultdict
from heapq import heappop, heappush
from math import dist


def xy(point):
    return point["x"], point["z"]


def inside(point, polygon):
    x, z = point
    return sum((a[1] > z) != (b[1] > z) and x < (b[0]-a[0]) * (z-a[1]) / (b[1]-a[1]) + a[0]
               for a, b in zip(polygon, polygon[-1:] + polygon[:-1])) % 2 == 1


def intersects(a, b, c, d):
    def cross(p, q, r):
        return (q[0]-p[0]) * (r[1]-p[1]) - (q[1]-p[1]) * (r[0]-p[0])

    return all(max(min(a[i], b[i]), min(c[i], d[i])) <= min(max(a[i], b[i]), max(c[i], d[i]))
               for i in (0, 1)) and cross(a, b, c) * cross(a, b, d) <= 0 and cross(c, d, a) * cross(c, d, b) <= 0


class FloorRoutes:
    def __init__(self, geometry, floor):
        self.floor = floor
        self.segments = []
        self.cache = {}
        self.areas = [[xy(p) for p in poly] for poly in geometry.get("areas", [])]
        self.zones = [[xy(p) for p in poly] for poly in geometry.get("zones", [])]
        self.mount_zones = self.zones + [[xy(p) for p in poly] for poly in geometry.get("mountZones", [])]
        walls = [(xy(w["a"]), xy(w["b"])) for w in geometry.get("walls", []) if w.get("policy") == "blocked"]
        for trail in geometry.get("pathways", []):
            for a, b in zip(trail, trail[1:]):
                if dist(a, b) < .001 or any(intersects(a, b, c, d) for c, d in walls):
                    continue
                if any(inside(a, polygon) or inside(b, polygon) or any(intersects(a, b, c, d)
                       for c, d in zip(polygon, polygon[-1:] + polygon[:-1])) for polygon in self.zones):
                    continue
                self.segments.append((tuple(a), tuple(b)))

    def mount_allowed(self, point):
        return any(inside(xy(point), area) for area in self.areas) and not any(inside(xy(point), zone) for zone in self.mount_zones)

    def route(self, start, end):
        if start["floorId"] != self.floor or end["floorId"] != self.floor:
            return None
        key = xy(start), xy(end)
        if key not in self.cache:
            self.cache[key] = self._route(*key)
        return self.cache[key]

    def _route(self, start, end):
        def key(point):
            return tuple(round(v * 1000) for v in point)

        coords, edges = {}, defaultdict(list)
        for a, b in self.segments:
            dx, dz = b[0] - a[0], b[1] - a[1]
            stops = [(0, a), (1, b)]
            for p in (start, end):
                t = ((p[0]-a[0]) * dx + (p[1]-a[1]) * dz) / (dx*dx + dz*dz)
                if 0 < t < 1 and dist(p, (a[0]+t*dx, a[1]+t*dz)) <= .001:
                    stops.append((t, p))
            points = [point for _, point in sorted(stops)]
            for point in points:
                coords[key(point)] = point
            for x, y in zip(points, points[1:]):
                if key(x) != key(y):
                    length = dist(x, y)
                    edges[key(x)].append((length, key(y)))
                    edges[key(y)].append((length, key(x)))
        root, target = key(start), key(end)
        if root not in coords or target not in coords:
            return None
        queue, best, previous = [(0, root)], {root: 0}, {}
        while queue:
            length, here = heappop(queue)
            if length != best[here]:
                continue
            if here == target:
                trail = []
                while here != root:
                    x, z = coords[here]
                    trail.append(dict(x=x, z=z, floorId=self.floor))
                    here = previous[here]
                return list(reversed(trail))[0:-1]
            for metres, there in edges[here]:
                candidate = length + metres
                if candidate < best.get(there, float("inf")):
                    best[there], previous[there] = candidate, here
                    heappush(queue, (candidate, there))
        return None
