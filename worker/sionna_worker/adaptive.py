"""Adaptive sampling for requested Wi-Fi receiver areas."""
from __future__ import annotations

import math

import numpy as np


def ring_mask(xs: np.ndarray, zs: np.ndarray, ring: list) -> np.ndarray:
    mask = np.zeros((zs.size, xs.size), dtype=bool)
    if len(ring) < 3:
        return mask
    points = [(p["x"], p["z"]) for p in ring]
    px, pz = zip(*points)
    ix = np.flatnonzero((xs >= min(px)) & (xs <= max(px)))
    iz = np.flatnonzero((zs >= min(pz)) & (zs <= max(pz)))
    if not ix.size or not iz.size:
        return mask
    x, z = xs[ix][None, :], zs[iz][:, None]
    inside = np.zeros((iz.size, ix.size), dtype=bool)
    for (ax, az), (bx, bz) in zip(points, points[1:] + points[:1]):
        if az != bz:
            inside ^= ((az > z) != (bz > z)) & (x < (bx - ax) * (z - az) / (bz - az) + ax)
    mask[np.ix_(iz, ix)] = inside
    return mask


def receiver_mask(centers: np.ndarray, area: dict | None) -> np.ndarray:
    if area is None:
        return np.ones(centers.shape[:2], dtype=bool)
    xs, zs = centers[0, :, 0], -centers[:, 0, 1]

    def mask_of(polygons):
        covered = np.zeros((zs.size, xs.size), dtype=bool)
        for polygon in polygons:
            shape = ring_mask(xs, zs, polygon["outer"])
            for hole in polygon.get("holes", []):
                shape &= ~ring_mask(xs, zs, hole)
            covered |= shape
        return covered

    return mask_of(area.get("include", [])) & ~mask_of(area.get("exclude", []))


def pass_budgets(cells: int, access_points: int, backend: str, map_count: int):
    # Cap total work per band and floor as transmitter count rises. CPU jobs
    # use a smaller ceiling. Individual solver passes grow geometrically.
    floor_budget = (160_000_000 if backend == "gpu" else 64_000_000) // max(1, map_count)
    ceiling = min(40_000_000 if backend == "gpu" else 16_000_000, max(250_000, floor_budget // access_points))
    initial = math.ceil(cells * 80 / 250_000) * 250_000
    remaining = ceiling
    target = min(8_000_000, max(250_000, initial), ceiling)
    while remaining:
        count = min(target, remaining)
        if remaining - count < 250_000:
            count = remaining
        yield count
        remaining -= count
        target *= 2


def solve_adaptive(trace, *, cells: int, access_points: int, backend: str, map_count: int, area: dict | None, seed: int):
    # Each pass uses its own seed. Average in watts, weighted by rays, so a
    # sparse hit contributes only the power estimated from those samples.
    accumulated = None
    total = 0
    passes = []
    for attempt, count in enumerate(pass_budgets(cells, access_points, backend, map_count)):
        watts, centers = trace(count, (seed + attempt) % (2**31))
        if accumulated is None:
            mask = receiver_mask(centers, area)
            accumulated = np.zeros(watts.shape, dtype=np.float64)
        accumulated += watts * count
        total += count
        passes.append(count)
        unresolved = int((mask & ~np.any(accumulated > 0, axis=0)).sum())
        if unresolved == 0:
            break
    return accumulated / total, centers, mask, {
        "samplesPerAp": total,
        "passes": passes,
        "receiverCells": int(mask.sum()),
        "unresolvedCells": unresolved,
    }


def trace_missing_cells(rt, scene, settings, rss_w, centers, mask, *, backend, map_count, transmit_w):
    """Check unresolved cells at their actual centers with the point path solver."""
    missing = np.argwhere(mask & ~np.any(rss_w > 1e-23, axis=0))
    if not len(missing):
        return 0, 0
    # Spread the bounded point pass over the entire unresolved grid.
    limit = max(128, (4096 if backend == "gpu" else 1024) // map_count)
    if len(missing) > limit:
        missing = missing[np.linspace(0, len(missing) - 1, limit, dtype=int)]
    solver = rt.PathSolver()
    resolved = 0
    for start in range(0, len(missing), 256):
        rows, cols = missing[start:start + 256].T
        names = []
        try:
            for y, x in zip(rows, cols):
                name = f"adaptive-rx-{len(names)}"
                scene.add(rt.Receiver(name=name, position=centers[y, x].tolist()))
                names.append(name)
            paths = solver(
                scene, max_depth=settings.max_depth, samples_per_src=4096,
                max_num_paths_per_src=65536, seed=settings.seed, los=True,
                specular_reflection=True, refraction=settings.refraction,
                diffraction=settings.diffraction, diffuse_reflection=settings.diffuse_reflection,
            )
            real, imag = (np.asarray(part) for part in paths.a)
            gains = np.sum(real**2 + imag**2, axis=-1)[:, 0, :, 0]
            power = gains * transmit_w[None, :]
            has_path = np.any(power > 1e-23, axis=1)
            rss_w[:, rows[has_path], cols[has_path]] = power[has_path].T
            resolved += int(has_path.sum())
        finally:
            for name in names:
                scene.remove(name)
    return len(missing), resolved
