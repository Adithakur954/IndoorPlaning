//! Automatic DAS design of one floor: where the antennas go, how they are
//! cabled, and which splitters, couplers and cables feed them, so that the
//! coverage target and the minimum EIRP the user typed are both met.
//!
//! It is separate from Fix EIRP (`eirp.rs`), which tunes an existing design.
//!
//! 1. **Need matrix**: for every possible antenna place and every floor cell,
//!    the EIRP that cell needs from that place (free-space loss, the walls in
//!    between at each band's loss, the antenna's pattern and, for a panel, the
//!    way it faces), worst band. A place is a point, a model and a direction, so
//!    omnis on the ceiling and panels on the walls compete for the same area.
//! 2. **Placement** at a design EIRP E: greedy maximum coverage by area, then
//!    redundant antennas are removed and two neighbours are replaced by one
//!    where possible. Spacing is a hard rule.
//! 3. **Routes**: a cable tree from the feed on a floor grid (walls cost extra,
//!    trays are cheaper, closed cells are never entered), grown from a trade-off
//!    between the least cable and the shortest way back to the feed.
//! 4. **Equipment**: bottom up over the tree. Every branch keeps its best
//!    options (input power it needs, highest it may get, cost); at each junction
//!    every coupler (both ways round) and splitter and at each run every cable
//!    type is tried.
//! 5. Steps 2-4 for rising E: a stronger antenna covers more, so fewer are
//!    needed, until the power at the feed no longer reaches. The cheapest design
//!    that meets everything wins. When the power is too small even at the
//!    minimum EIRP, the shortfall and the largest part that works are returned.
//!
//! The coverage here is an estimate for choosing places; the planner confirms a
//! design with its own link budget and its own prediction.

use crate::js::jnum;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BinaryHeap, HashMap};

const FAR: f32 = 1.0e6;
// Beyond this distance the request's `fillDb` (dB per decade) is added: what the
// other antennas and reflections bring (see autoDesign.js, fitted to the predictions).
/// Room between two pieces of equipment (m), so each can be mounted and seen.
const APART_M: f64 = 1.2;
/// A new branch leaves the cable tree at least this far from the feed, an
/// antenna or another branch point, so splitters and couplers are spread out
/// along the run instead of piled at the shaft (an existing branch point may
/// still take one more branch).
const BRANCH_APART_M: f64 = 3.0;
/// two branch points closer than this may become one part (a 3- or 4-way splitter)
const MERGE_M: f64 = 8.0;
const FILL_FROM_M: f64 = 3.0;

struct Wall {
    a: [f64; 2],
    b: [f64; 2],
    loss: Vec<f64>,
    /// no cable may cross it
    blocked: bool,
}
struct Model {
    gain: Vec<f64>,
    /// loss below the peak per zenith degree (0 up, 180 down), per band
    v: Vec<Vec<f64>>,
    /// loss per degree counter-clockwise from the main beam, per band; empty for an omni
    h: Vec<Vec<f64>>,
    /// the most the two together take off, per band
    cap: Vec<f64>,
}
/// Which antenna, and for a panel where it points.
#[derive(Clone, Copy)]
struct Aim {
    model: usize,
    /// plan azimuth (from +x towards +z) and tilt below the horizon, radians
    az: f64,
    tilt: f64,
}
struct CableType {
    id: String,
    per_m: Vec<f64>,
    base: Vec<f64>,
    cost: f64,
    /// the longest run this type may be used for (m); infinite: no limit
    max_run: f64,
}
/// A free output the design starts from.
struct Feed {
    key: String,
    power: Vec<f64>,
    /// all bands together
    watts: f64,
    pos: [f64; 2],
    /// cable outside the floor grid (up or down from the part)
    extra: f64,
    cell: usize,
    /// grid cost from the feed to every cell
    reach: Vec<f64>,
}
struct Part {
    id: String,
    coupler: bool,
    ways: usize,
    /// rated input power of all bands together
    max_w: f64,
    /// per output, per band (a coupler: through, tap)
    loss: Vec<Vec<f64>>,
}
struct Grid {
    x0: f64,
    z0: f64,
    cell: f64,
    nx: usize,
    nz: usize,
    open: Vec<bool>,
    tray: Vec<bool>,
    /// cost of the step to the right / down, infinite when closed
    right: Vec<f64>,
    down: Vec<f64>,
}
/// An antenna to feed: its place, the model it is and where it points.
#[derive(Clone)]
struct Term {
    pos: [f64; 2],
    aim: Aim,
    id: Option<String>,
}

fn f(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64).filter(|x| x.is_finite())
}
fn nums(v: Option<&Value>) -> Vec<f64> {
    v.and_then(Value::as_array).map(|a| a.iter().map(|x| x.as_f64().unwrap_or(0.0)).collect()).unwrap_or_default()
}
fn list<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v.get(k).and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or(&[])
}
fn pt(v: &Value) -> [f64; 2] {
    let a = nums(Some(v));
    [a.first().copied().unwrap_or(0.0), a.get(1).copied().unwrap_or(0.0)]
}
fn text(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}
fn aim(v: &Value) -> Aim {
    Aim { model: f(v, "model").unwrap_or(0.0) as usize, az: f(v, "azimuthDeg").unwrap_or(0.0).to_radians(), tilt: f(v, "tiltDeg").unwrap_or(0.0).to_radians() }
}
fn dist(a: [f64; 2], b: [f64; 2]) -> f64 {
    libm::hypot(a[0] - b[0], a[1] - b[1])
}

/// Does the segment p-q cross the wall?
fn crosses(p: [f64; 2], q: [f64; 2], w: &Wall) -> bool {
    if p[0].max(q[0]) < w.a[0].min(w.b[0]) || p[0].min(q[0]) > w.a[0].max(w.b[0]) || p[1].max(q[1]) < w.a[1].min(w.b[1]) || p[1].min(q[1]) > w.a[1].max(w.b[1]) {
        return false;
    }
    let side = |a: [f64; 2], b: [f64; 2], c: [f64; 2]| (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    let (d1, d2) = (side(w.a, w.b, p), side(w.a, w.b, q));
    let (d3, d4) = (side(p, q, w.a), side(p, q, w.b));
    (d1 > 0.0) != (d2 > 0.0) && (d3 > 0.0) != (d4 > 0.0)
}

struct Problem {
    nb: usize,
    feeds: Vec<Feed>,
    freq: Vec<f64>,
    offset: Vec<f64>,
    target: f64,
    cells: Vec<[f64; 3]>,
    total_area: f64,
    /// the room of each cell (-1: none) and the area of each room
    cell_room: Vec<i32>,
    room_area: Vec<f64>,
    dh: f64,
    fill: f64,
    walls: Vec<Wall>,
    models: Vec<Model>,
    cables: Vec<CableType>,
    parts: Vec<Part>,
    /// attenuators: (index in parts, loss)
    pads: Vec<usize>,
    grid: Grid,
    turn: f64,
    /// parts already on the floor: new junctions keep `apart` from them
    avoid: Vec<[f64; 2]>,
    /// least distance between two splitters / couplers (m)
    apart: f64,
    part_cost: f64,
    antenna_cost: f64,
}

impl Problem {
    /// EIRP every band needs at a cell from the antenna `aim` at `at`.
    fn need(&self, at: [f64; 2], aim: Aim, cell: [f64; 3], limit: f64, out: &mut [f64]) -> f64 {
        let model = &self.models[aim.model];
        let d = dist(at, [cell[0], cell[1]]);
        let r = libm::hypot(d, self.dh).max(0.5);
        let (theta, phi) = if model.h.is_empty() {
            ((90.0 + libm::atan2(self.dh, d.max(1e-6)).to_degrees()).clamp(0.0, 180.0), 0)
        } else {
            // the direction as the tilted antenna sees it: ahead, to its left, up
            let (dx, dz) = (cell[0] - at[0], cell[1] - at[1]);
            let (ca, sa, ct, st) = (libm::cos(aim.az), libm::sin(aim.az), libm::cos(aim.tilt), libm::sin(aim.tilt));
            let (ahead, left) = (dx * ca + dz * sa, dx * sa - dz * ca);
            let (x, up) = (ct * ahead + st * self.dh, st * ahead - ct * self.dh);
            let theta = libm::atan2(libm::hypot(x, left), up).to_degrees();
            (theta, (libm::atan2(left, x).to_degrees().round() + 360.0) as usize % 360)
        };
        let k = theta as usize;
        let t = theta - k as f64;
        let mut worst = f64::NEG_INFINITY;
        for b in 0..self.nb {
            let v = &model.v[b];
            let mut off = if v.len() > 180 { v[k] * (1.0 - t) + v[(k + 1).min(180)] * t } else { 0.0 };
            if let Some(h) = model.h.get(b) {
                off = (off + h.get(phi).copied().unwrap_or(0.0)).min(model.cap[b]);
            }
            let free = 20.0 * libm::log10(r) - self.fill * libm::log10((r / FILL_FROM_M).max(1.0)) + 20.0 * libm::log10(self.freq[b]) - 27.55;
            out[b] = self.target + self.offset[b] + free + off;
            worst = worst.max(out[b]);
        }
        if worst > limit {
            return f64::INFINITY; // out of reach even without walls
        }
        for w in &self.walls {
            if crosses(at, [cell[0], cell[1]], w) {
                for b in 0..self.nb {
                    out[b] += w.loss[b];
                }
            }
        }
        out.iter().copied().fold(f64::NEG_INFINITY, f64::max)
    }
}

// ------------------------------------------------------------- placement

struct Placer<'a> {
    cand: &'a [[f64; 2]],
    /// the model at each place
    kind: &'a [usize],
    /// the places that may be used
    open: &'a [bool],
    need: &'a [Vec<f32>],
    area: &'a [[f64; 3]],
    total: f64,
    /// cells already covered by antennas that stay
    base: &'a [bool],
    /// antennas that stay (spacing)
    keep: &'a [[f64; 2]],
    spacing: f64,
    max: usize,
    /// area wanted
    target: f64,
    /// the room of each cell (-1 none) and the area each room needs covered (0: no requirement)
    room: &'a [i32],
    room_goal: &'a [f64],
}

impl Placer<'_> {
    fn free(&self, c: usize, chosen: &[usize]) -> bool {
        self.keep.iter().all(|k| dist(*k, self.cand[c]) >= self.spacing - 1e-9) && chosen.iter().all(|&o| dist(self.cand[o], self.cand[c]) >= self.spacing - 1e-9)
    }
    fn counts(&self, chosen: &[usize], e: f32) -> (Vec<u16>, f64) {
        let mut n: Vec<u16> = self.base.iter().map(|b| *b as u16).collect();
        for &c in chosen {
            for (i, v) in self.need[c].iter().enumerate() {
                n[i] += (*v <= e) as u16;
            }
        }
        let a = n.iter().zip(self.area).filter(|(n, _)| **n > 0).map(|(_, c)| c[2]).sum();
        (n, a)
    }
    /// covered area per room
    fn room_got(&self, n: &[u16]) -> Vec<f64> {
        let mut out = vec![0.0; self.room_goal.len()];
        for (i, k) in n.iter().enumerate() {
            if *k > 0 {
                if let Some(r) = self.room.get(i).filter(|r| **r >= 0 && (**r as usize) < out.len()) {
                    out[*r as usize] += self.area[i][2];
                }
            }
        }
        out
    }
    fn rooms_ok(&self, got: &[f64]) -> bool {
        got.iter().zip(self.room_goal).all(|(g, w)| *g >= w - 1e-9)
    }
    /// the place that adds the most area (area in a room still short of its
    /// requirement counts four times); a small credit for signal in hand breaks ties
    fn best(&self, n: &[u16], chosen: &[usize], near: Option<[f64; 2]>, only: Option<usize>, e: f32, rg: &[f64]) -> Option<(usize, f64)> {
        let short = |i: usize| self.room.get(i).map_or(false, |r| *r >= 0 && (*r as usize) < rg.len() && rg[*r as usize] < self.room_goal[*r as usize] - 1e-9);
        let mut best: Option<(usize, f64, f64)> = None;
        for c in 0..self.cand.len() {
            if !self.open[c] || only.map_or(false, |m| m != self.kind[c]) || near.map_or(false, |m| dist(m, self.cand[c]) > 8.0) || chosen.contains(&c) || !self.free(c, chosen) {
                continue;
            }
            let (mut gain, mut weighted, mut credit) = (0.0, 0.0, 0.0);
            for (i, v) in self.need[c].iter().enumerate() {
                if n[i] == 0 && *v <= e {
                    gain += self.area[i][2];
                    weighted += self.area[i][2] * if short(i) { 4.0 } else { 1.0 };
                    credit += self.area[i][2] * ((e - *v).min(10.0) as f64) / 10.0;
                }
            }
            let score = weighted + 0.1 * credit;
            if gain > 0.0 && best.map_or(true, |b| score > b.2 + 1e-9) {
                best = Some((c, gain, score));
            }
        }
        best.map(|b| (b.0, b.1))
    }
    /// The models mixed, or one of them alone where that takes fewer antennas.
    /// (places, covered area, every room requirement met)
    fn place(&self, e: f64) -> (Vec<usize>, f64, bool) {
        let mut best = self.place_with(e, None);
        let mut kinds: Vec<usize> = self.kind.iter().zip(self.open).filter(|(_, o)| **o).map(|(k, _)| *k).collect();
        kinds.sort_unstable();
        kinds.dedup();
        if kinds.len() > 1 {
            for m in kinds {
                let one = self.place_with(e, Some(m));
                let (a, b) = (one.1 >= self.target - 1e-9 && one.2, best.1 >= self.target - 1e-9 && best.2);
                if (a && !b) || (a && b && one.0.len() < best.0.len()) || (!a && !b && one.1 > best.1 + 1e-9) {
                    best = one;
                }
            }
        }
        best
    }
    fn place_with(&self, e: f64, only: Option<usize>) -> (Vec<usize>, f64, bool) {
        let e = e as f32;
        let mut chosen: Vec<usize> = vec![];
        let (mut n, mut got) = self.counts(&chosen, e);
        let mut rg = self.room_got(&n);
        while (got < self.target - 1e-9 || !self.rooms_ok(&rg)) && chosen.len() < self.max {
            let Some((c, gain)) = self.best(&n, &chosen, None, only, e, &rg) else { break };
            // no antenna for a crumb, unless it completes the target or a room
            if gain < self.total * 0.0005 && got + gain < self.target && self.rooms_ok(&rg) {
                break;
            }
            chosen.push(c);
            (n, got) = self.counts(&chosen, e);
            rg = self.room_got(&n);
        }
        let goal = got.min(self.target);
        // what each room has reached (or needs) is kept while thinning out
        let rgoal: Vec<f64> = rg.iter().zip(self.room_goal).map(|(g, w)| g.min(*w)).collect();
        let holds = |set: &[usize]| {
            let (n, a) = self.counts(set, e);
            a >= goal - 1e-9 && self.room_got(&n).iter().zip(&rgoal).all(|(g, w)| *g >= w - 1e-9)
        };
        let mut changed = true;
        while changed {
            changed = false;
            // antennas the result does not need
            for i in (0..chosen.len()).rev() {
                let mut less = chosen.clone();
                less.remove(i);
                if holds(&less) {
                    chosen = less;
                    changed = true;
                }
            }
            // two neighbours replaced by one between them
            'pairs: for i in 0..chosen.len() {
                for j in i + 1..chosen.len() {
                    let (a, b) = (self.cand[chosen[i]], self.cand[chosen[j]]);
                    if dist(a, b) > 20.0 {
                        continue;
                    }
                    let rest: Vec<usize> = chosen.iter().enumerate().filter(|(k, _)| *k != i && *k != j).map(|(_, c)| *c).collect();
                    let (n, _) = self.counts(&rest, e);
                    let rg = self.room_got(&n);
                    if let Some((c, _)) = self.best(&n, &rest, Some([(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0]), only, e, &rg) {
                        let mut one = rest.clone();
                        one.push(c);
                        if holds(&one) {
                            chosen = one;
                            changed = true;
                            break 'pairs;
                        }
                    }
                }
            }
        }
        let (n, got) = self.counts(&chosen, e);
        let ok = self.rooms_ok(&self.room_got(&n));
        (chosen, got, ok)
    }
}

// ---------------------------------------------------------------- routes

#[derive(Clone)]
struct TreeNode {
    cell: usize,
    children: Vec<usize>,
    term: Option<usize>,
    run: f64,
}

#[derive(PartialEq)]
struct Item(f64, usize);
impl Eq for Item {}
impl Ord for Item {
    fn cmp(&self, o: &Self) -> std::cmp::Ordering {
        o.0.total_cmp(&self.0).then(o.1.cmp(&self.1))
    }
}
impl PartialOrd for Item {
    fn partial_cmp(&self, o: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}

impl Grid {
    fn centre(&self, c: usize) -> [f64; 2] {
        [self.x0 + ((c % self.nx) as f64 + 0.5) * self.cell, self.z0 + ((c / self.nx) as f64 + 0.5) * self.cell]
    }
    fn nearest(&self, p: [f64; 2]) -> Option<usize> {
        (0..self.open.len()).filter(|c| self.open[*c]).min_by(|a, b| dist(self.centre(*a), p).total_cmp(&dist(self.centre(*b), p)))
    }
    /// The cell a cable ends at for an antenna: the nearest one on its own side of the wall.
    fn beside(&self, p: [f64; 2], walls: &[Wall]) -> Option<usize> {
        let mut near: Vec<(f64, usize)> = (0..self.open.len()).filter(|c| self.open[*c]).map(|c| (dist(self.centre(c), p), c)).filter(|x| x.0 <= 2.0 * self.cell).collect();
        near.sort_by(|a, b| a.0.total_cmp(&b.0));
        near.iter().map(|x| x.1).find(|c| !walls.iter().any(|w| crosses(p, self.centre(*c), w))).or_else(|| self.nearest(p))
    }
    /// (neighbour, cost) in direction 0 right, 1 down, 2 left, 3 up
    fn step(&self, c: usize, d: usize) -> Option<(usize, f64)> {
        let (x, z) = (c % self.nx, c / self.nx);
        let (n, cost) = match d {
            0 if x + 1 < self.nx => (c + 1, self.right[c]),
            1 if z + 1 < self.nz => (c + self.nx, self.down[c]),
            2 if x > 0 => (c - 1, self.right[c - 1]),
            3 if z > 0 => (c - self.nx, self.down[c - self.nx]),
            _ => return None,
        };
        cost.is_finite().then_some((n, cost))
    }
}

impl Grid {
    /// cost of the cheapest way from one cell to every other
    fn reach(&self, from: usize) -> Vec<f64> {
        let mut out = vec![f64::INFINITY; self.open.len()];
        out[from] = 0.0;
        let mut heap = BinaryHeap::from([Item(0.0, from)]);
        while let Some(Item(c, s)) = heap.pop() {
            if c > out[s] {
                continue;
            }
            for d in 0..4 {
                if let Some((n, w)) = self.step(s, d) {
                    if c + w < out[n] {
                        out[n] = c + w;
                        heap.push(Item(c + w, n));
                    }
                }
            }
        }
        out
    }
}

fn grow(tree: &mut Vec<TreeNode>, parent: usize, cell: usize, term: Option<usize>, run: f64) -> usize {
    tree.push(TreeNode { cell, children: vec![], term, run });
    let id = tree.len() - 1;
    tree[parent].children.push(id);
    id
}

/// A cable tree from the feed to every terminal; alpha 0: least cable, 1: shortest ways to the feed.
/// None when a terminal cannot be reached.
fn route(g: &Grid, turn: f64, feed: usize, terms: &[usize], alpha: f64, avoid: &[[f64; 2]], apart: f64) -> Option<Vec<TreeNode>> {
    // node 0 is the feed's port (one cable), node 1 the first point it can branch at
    let mut tree = vec![TreeNode { cell: feed, children: vec![], term: None, run: 0.0 }];
    grow(&mut tree, 0, feed, None, 0.0);
    let mut left: Vec<usize> = (0..terms.len()).collect();
    let n = g.open.len();
    let mut cost_to = vec![f64::INFINITY; n * 4];
    let mut from = vec![usize::MAX; n * 4];
    while !left.is_empty() {
        cost_to.iter_mut().for_each(|d| *d = f64::INFINITY);
        from.iter_mut().for_each(|d| *d = usize::MAX);
        let mut heap = BinaryHeap::new();
        let mut owner: BTreeMap<usize, usize> = BTreeMap::new();
        // a part needs its own place: not on the feed, an antenna or another part
        // (a junction of k branches may hold a row of parts, APART_M apart along x: see Equip::junction)
        let ends: Vec<[f64; 2]> = tree.iter().enumerate().filter(|(i, t)| *i == 0 || t.term.is_some() || (*i > 1 && t.children.len() > 1))
            .flat_map(|(_, t)| {
                let c = g.centre(t.cell);
                let row = t.children.len().saturating_sub(1).max(1);
                (0..row).map(move |k| [c[0] + APART_M * k as f64, c[1]])
            })
            .collect();
        // a part already on the floor stands anywhere in its cell: half a cell more
        // how far a new part here would stand from the nearest end or existing part
        let room = |t: &TreeNode| {
            let c = g.centre(t.cell);
            let a = ends.iter().map(|e| dist(*e, c)).fold(f64::INFINITY, f64::min);
            let b = avoid.iter().map(|e| dist(*e, c) - g.cell * 0.75).fold(f64::INFINITY, f64::min);
            a.min(b)
        };
        let clear = |i: usize, t: &TreeNode| t.term.is_none() && (t.children.len() > 1 && i > 1 || room(t) >= apart);
        let any = tree.iter().enumerate().skip(1).any(|(i, t)| clear(i, t));
        // nowhere far enough (the feed and the first antenna close together): only the
        // places farthest from everything, never one beside an antenna or a part
        let best = tree.iter().skip(1).filter(|t| t.term.is_none()).map(|t| room(t)).fold(f64::NEG_INFINITY, f64::max);
        let roomy = |t: &TreeNode| room(t) >= best - g.cell * 0.5;
        for (i, t) in tree.iter().enumerate().skip(1) {
            if t.term.is_some() || (any && !clear(i, t)) || (!any && !roomy(t)) {
                continue; // an antenna is the end of its cable
            }
            if owner.get(&t.cell).map_or(true, |o| tree[*o].run > t.run) {
                owner.insert(t.cell, i);
            }
            for d in 0..4 {
                let c = alpha * t.run;
                if c < cost_to[t.cell * 4 + d] {
                    cost_to[t.cell * 4 + d] = c;
                    heap.push(Item(c, t.cell * 4 + d));
                }
            }
        }
        let mut hit = None;
        while let Some(Item(c, s)) = heap.pop() {
            if c > cost_to[s] {
                continue;
            }
            let (cell, dir) = (s / 4, s % 4);
            if let Some(k) = left.iter().position(|t| terms[*t] == cell) {
                hit = Some((k, s));
                break;
            }
            let moving = from[s] != usize::MAX;
            for d in 0..4 {
                if moving && (d + 2) % 4 == dir {
                    continue;
                }
                if let Some((nb, cost)) = g.step(cell, d) {
                    let nc = c + cost + if moving && d != dir { turn } else { 0.0 };
                    if nc < cost_to[nb * 4 + d] - 1e-12 {
                        cost_to[nb * 4 + d] = nc;
                        from[nb * 4 + d] = s;
                        heap.push(Item(nc, nb * 4 + d));
                    }
                }
            }
        }
        let (k, mut s) = hit?;
        let t = left.remove(k);
        let mut path = vec![s / 4];
        while from[s] != usize::MAX {
            s = from[s];
            path.push(s / 4);
        }
        path.reverse();
        let mut at = owner[&path[0]];
        for c in &path[1..] {
            let run = tree[at].run + g.cell;
            at = grow(&mut tree, at, *c, None, run);
        }
        let run = tree[at].run;
        grow(&mut tree, at, terms[t], Some(t), run);
    }
    Some(tree)
}

/// Corners only. Where the run starts or ends at an exact place (the feed, an
/// antenna) the grid's line is moved onto it, so the cable arrives squarely.
fn straighten(mut pts: Vec<[f64; 2]>, exact_start: bool, exact_end: bool) -> Vec<[f64; 2]> {
    let n = pts.len();
    for (on, rev) in [(exact_start, false), (exact_end, true)] {
        if !on || n < 4 {
            continue;
        }
        let at = |k: usize| if rev { n - 1 - k } else { k };
        let (p, a, b) = (pts[at(0)], pts[at(1)], pts[at(2)]);
        let axis = if (a[1] - b[1]).abs() < 1e-9 { 1 } else { 0 };
        let mut k = 1;
        while k < n - 1 && (pts[at(k)][axis] - a[axis]).abs() < 1e-9 {
            pts[at(k)][axis] = p[axis];
            k += 1;
        }
    }
    let mut out: Vec<[f64; 2]> = vec![];
    for p in pts {
        if out.last().map_or(false, |l| dist(*l, p) < 1e-6) {
            continue;
        }
        while out.len() > 1 {
            let (a, b) = (out[out.len() - 2], out[out.len() - 1]);
            let cross = (b[0] - a[0]) * (p[1] - b[1]) - (b[1] - a[1]) * (p[0] - b[0]);
            if cross.abs() > 1e-6 {
                break;
            }
            out.pop(); // straight on, or a step back along the same line
        }
        out.push(p);
    }
    out
}

// ------------------------------------------------------------- equipment

#[derive(Clone)]
enum Choice {
    Leaf(usize),
    /// cable type, length, polyline (from the upstream end), what it feeds
    Run { cable: usize, length: f64, points: Vec<[f64; 2]>, child: usize },
    /// part, place, what each output feeds
    Split { part: usize, at: [f64; 2], children: Vec<usize> },
}
#[derive(Clone)]
struct Opt {
    lo: Vec<f64>,
    hi: Vec<f64>,
    cost: f64,
    choice: Choice,
}
struct Equip<'a> {
    p: &'a Problem,
    feed: &'a Feed,
    terms: &'a [Term],
    tree: &'a [TreeNode],
    min: f64,
    max: f64,
    arena: Vec<Opt>,
    tried: usize,
    /// below(i) per tree node: it depends on the node only
    memo: HashMap<usize, Vec<usize>>,
}

impl Equip<'_> {
    fn slack(&self, lo: &[f64]) -> f64 {
        lo.iter().zip(&self.feed.power).map(|(l, f)| l - f).fold(f64::NEG_INFINITY, f64::max)
    }
    /// Keep the cheapest per 0.25 dB of input power (and of headroom when there is a maximum).
    fn keep(&mut self, list: Vec<Opt>) -> Vec<usize> {
        self.tried += list.len();
        let mut best: BTreeMap<(i64, i64), Opt> = BTreeMap::new();
        for o in list {
            if o.lo.iter().zip(&o.hi).any(|(l, h)| l > h) {
                continue;
            }
            let s = (self.slack(&o.lo) * 4.0).ceil() as i64;
            let room = o.hi.iter().zip(&self.feed.power).map(|(h, f)| h - f).fold(f64::INFINITY, f64::min);
            let r = if room.is_finite() { -((room * 2.0).floor() as i64) } else { i64::MIN };
            match best.get(&(s, r)) {
                Some(b) if b.cost <= o.cost + 1e-9 => {}
                _ => {
                    best.insert((s, r), o);
                }
            }
        }
        let mut out: Vec<(i64, f64, usize)> = vec![];
        for ((_, r), o) in best {
            // needing more power and giving no more room or saving: never better
            if out.iter().any(|(r2, c, _)| *r2 <= r && *c <= o.cost + 1e-9) {
                continue;
            }
            let cost = o.cost;
            self.arena.push(o);
            out.push((r, cost, self.arena.len() - 1));
        }
        out.into_iter().map(|x| x.2).collect()
    }
    fn run(&mut self, child: &[usize], length: f64, points: &[[f64; 2]]) -> Vec<usize> {
        let mut list = vec![];
        for (k, c) in self.p.cables.iter().enumerate() {
            if length > c.max_run + 1e-9 {
                continue; // too long for this type (a thin jumper over a long run)
            }
            let loss: Vec<f64> = c.per_m.iter().zip(&c.base).map(|(m, b)| m * length + b).collect();
            for &o in child {
                let x = &self.arena[o];
                list.push(Opt {
                    lo: x.lo.iter().zip(&loss).map(|(a, l)| a + l).collect(),
                    hi: x.hi.iter().zip(&loss).map(|(a, l)| a + l).collect(),
                    cost: x.cost + c.cost * length,
                    choice: Choice::Run { cable: k, length, points: points.to_vec(), child: o },
                });
            }
        }
        self.keep(list)
    }
    fn join(&self, part: usize, kids: &[usize], at: [f64; 2]) -> Opt {
        let p = &self.p.parts[part];
        let nb = self.p.nb;
        let (mut lo, mut hi, mut cost) = (vec![f64::NEG_INFINITY; nb], vec![f64::INFINITY; nb], self.p.part_cost);
        // never above its power rating: the bands fall together on the way from the feed
        let rated = 10.0 * libm::log10(p.max_w / self.feed.watts);
        for (port, k) in kids.iter().enumerate() {
            let x = &self.arena[*k];
            for b in 0..nb {
                lo[b] = lo[b].max(x.lo[b] + p.loss[port][b]);
                hi[b] = hi[b].min(x.hi[b] + p.loss[port][b]).min(self.feed.power[b] + rated);
            }
            cost += x.cost;
        }
        Opt { lo, hi, cost, choice: Choice::Split { part, at, children: kids.to_vec() } }
    }
    /// A cable, also with an attenuator at its far end where the power is more than the maximum allows.
    fn padded(&mut self, child: &[usize], length: f64, points: &[[f64; 2]]) -> Vec<usize> {
        let mut out = self.run(child, length, points);
        let end = points[points.len() - 1];
        let before = if points.len() > 1 { points[points.len() - 2] } else { end };
        let full = dist(before, end).max(1e-6);
        let back = (full / 2.0).min(APART_M);
        let at = [end[0] + (before[0] - end[0]) * back / full, end[1] + (before[1] - end[1]) * back / full];
        let after = self.run(child, back, &[at, end]);
        let mut list = vec![];
        for &pad in &self.p.pads {
            for k in &after {
                list.push(self.join(pad, &[*k], at));
            }
        }
        let list = self.keep(list);
        let mut first = points.to_vec();
        *first.last_mut().unwrap() = at;
        out.extend(self.run(&list, length - back, &first));
        out
    }
    /// All ways to feed several branches from one point.
    fn junction(&mut self, branches: &[Vec<usize>], at: [f64; 2]) -> Vec<usize> {
        let n = branches.len();
        let full = (1usize << n) - 1;
        let mut sets: Vec<Vec<usize>> = vec![vec![]; full + 1];
        for mask in 1..=full {
            let size = mask.count_ones() as usize;
            if size == 1 {
                sets[mask] = branches[mask.trailing_zeros() as usize].clone();
                continue;
            }
            // a part feeding another part beside it: a short cable between them
            let place = |m: usize| {
                let k = n as f64 - m.count_ones() as f64;
                [at[0] + APART_M * k, at[1]]
            };
            let here = place(mask);
            let mut groups: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
            let mut sub = (mask - 1) & mask;
            while sub > 0 {
                let g = if sub.count_ones() > 1 {
                    let kids = sets[sub].clone();
                    let there = place(sub);
                    self.run(&kids, dist(here, there), &[here, there])
                } else {
                    sets[sub].clone()
                };
                groups.insert(sub, g);
                sub = (sub - 1) & mask;
            }
            let lowest = mask & mask.wrapping_neg();
            let mut list = vec![];
            for (pi, part) in self.p.parts.iter().enumerate() {
                if part.ways == 2 {
                    for (a, ga) in &groups {
                        if !part.coupler && a & lowest == 0 {
                            continue; // a splitter's outputs are alike: one order is enough
                        }
                        for x in ga {
                            for y in &groups[&(mask & !a)] {
                                list.push(self.join(pi, &[*x, *y], here));
                            }
                        }
                    }
                } else if part.ways == size {
                    // one branch per output; the cheapest option of each that needs no more than the leading one
                    let singles: Vec<&Vec<usize>> = (0..n).filter(|i| mask >> i & 1 == 1).map(|i| &sets[1 << i]).collect();
                    for lead in singles.iter().flat_map(|s| s.iter()) {
                        let want = self.slack(&self.arena[*lead].lo);
                        let kids: Vec<usize> = singles
                            .iter()
                            .filter_map(|s| s.iter().copied().filter(|o| self.slack(&self.arena[*o].lo) <= want + 1e-9).min_by(|a, b| self.arena[*a].cost.total_cmp(&self.arena[*b].cost)))
                            .collect();
                        if kids.len() == size {
                            list.push(self.join(pi, &kids, here));
                        }
                    }
                }
            }
            sets[mask] = self.keep(list);
        }
        std::mem::take(&mut sets[full])
    }
    /// what feeds node `i`, from the node itself down
    fn below(&mut self, i: usize) -> Vec<usize> {
        if let Some(hit) = self.memo.get(&i) {
            return hit.clone();
        }
        let out = self.below_new(i);
        self.memo.insert(i, out.clone());
        out
    }
    fn below_new(&mut self, i: usize) -> Vec<usize> {
        let tree = self.tree;
        if let Some(t) = tree[i].term {
            let g = &self.p.models[self.terms[t].aim.model].gain;
            let o = Opt {
                lo: g.iter().map(|g| self.min - g).collect(),
                hi: g.iter().map(|g| self.max - g).collect(),
                cost: self.p.antenna_cost,
                choice: Choice::Leaf(t),
            };
            return self.keep(vec![o]);
        }
        let paths: Vec<(Vec<[f64; 2]>, usize)> = tree[i].children.iter().map(|k| self.path(i, *k)).collect();
        let mut branches = vec![];
        for (pts, end) in &paths {
            let b = self.cable_to(pts.clone(), *end, i == 0);
            if b.is_empty() {
                return vec![];
            }
            branches.push(b);
        }
        let here = self.p.grid.centre(tree[i].cell);
        let mut found = self.junction(&branches, here);
        // a branch point a few metres on: its branches fed from here as well, so
        // one 3- or 4-way part can replace two 2-way parts
        let most = self.p.parts.iter().filter(|p| !p.coupler).map(|p| p.ways).max().unwrap_or(2);
        let near: Vec<usize> = (0..paths.len()).filter(|&n| tree[paths[n].1].term.is_none() && polyline(&paths[n].0) <= MERGE_M).collect();
        // every set of them (each, and together)
        for mask in 1usize..(1 << near.len()) {
            let pulled: Vec<usize> = (0..near.len()).filter(|k| mask >> k & 1 == 1).map(|k| near[k]).collect();
            let size = paths.len() - pulled.len() + pulled.iter().map(|&n| tree[paths[n].1].children.len()).sum::<usize>();
            if size > most {
                continue;
            }
            let mut merged: Vec<Vec<usize>> = (0..paths.len()).filter(|m| !pulled.contains(m)).map(|m| branches[m].clone()).collect();
            let mut ok = true;
            'pull: for &n in &pulled {
                let (pts, end) = &paths[n];
                for k in &tree[*end].children {
                    let (more, last) = self.path(*end, *k);
                    let mut through = pts.clone();
                    through.extend_from_slice(&more[1..]);
                    let b = self.cable_to(through, last, i == 0);
                    if b.is_empty() {
                        ok = false;
                        break 'pull;
                    }
                    merged.push(b);
                }
            }
            if ok {
                let extra = self.junction(&merged, here);
                let list: Vec<Opt> = found.iter().chain(&extra).map(|&o| self.arena[o].clone()).collect();
                found = self.keep(list);
            }
        }
        found
    }
    /// the polyline from node `top` through `first` to the next junction or antenna, and that node
    fn path(&self, top: usize, first: usize) -> (Vec<[f64; 2]>, usize) {
        let (tree, p) = (self.tree, self.p);
        let mut points = vec![if top == 0 { self.feed.pos } else { p.grid.centre(tree[top].cell) }];
        let mut i = first;
        loop {
            points.push(match tree[i].term {
                Some(t) => self.terms[t].pos,
                None => p.grid.centre(tree[i].cell),
            });
            if tree[i].term.is_some() || tree[i].children.len() != 1 {
                break;
            }
            i = tree[i].children[0];
        }
        (points, i)
    }
    /// the cable along `points` to node `end`, with what `end` feeds
    fn cable_to(&mut self, points: Vec<[f64; 2]>, end: usize, from_feed: bool) -> Vec<usize> {
        let p = self.p;
        let points = straighten(points, from_feed, self.tree[end].term.is_some());
        let length = points.windows(2).map(|w| dist(w[0], w[1])).sum::<f64>() + if from_feed { self.feed.extra } else { 0.0 };
        let child = self.below(end);
        if child.is_empty() {
            return vec![];
        }
        if self.max.is_finite() && length > 2.0 && !p.pads.is_empty() {
            return self.padded(&child, length, &points);
        }
        self.run(&child, length, &points)
    }
    /// the cable from node `top` through `first` to the next junction or antenna
    fn branch(&mut self, top: usize, first: usize) -> Vec<usize> {
        let (points, end) = self.path(top, first);
        self.cable_to(points, end, top == 0)
    }
}

fn polyline(pts: &[[f64; 2]]) -> f64 {
    pts.windows(2).map(|w| dist(w[0], w[1])).sum()
}

struct Net {
    cost: f64,
    root: usize,
    arena: Vec<Opt>,
}
/// Cheapest equipment for one cable tree, or how many dB the feed is short of.
fn equip(p: &Problem, feed: &Feed, tree: &[TreeNode], terms: &[Term], min: f64, max: f64, tried: &mut usize) -> Result<Net, f64> {
    let mut e = Equip { p, feed, terms, tree, min, max, arena: vec![], tried: 0, memo: HashMap::new() };
    let roots = e.branch(0, tree[0].children[0]);
    *tried += e.tried;
    let fits = |o: &Opt| (0..p.nb).all(|b| o.lo[b] <= feed.power[b] + 1e-9 && o.hi[b] >= feed.power[b] - 1e-9);
    let root = roots.iter().copied().filter(|r| fits(&e.arena[*r])).min_by(|a, b| e.arena[*a].cost.total_cmp(&e.arena[*b].cost));
    match root {
        Some(root) => Ok(Net { cost: e.arena[root].cost, root, arena: e.arena }),
        None => Err(roots.iter().map(|r| e.slack(&e.arena[*r].lo)).fold(f64::INFINITY, f64::min)),
    }
}

/// One feed with the antennas (indices into the design's) it serves.
struct Branch {
    feed: usize,
    terms: Vec<usize>,
    net: Net,
    longest: f64,
    /// where its splitters and couplers stand (the branch points of its cable tree)
    joints: Vec<[f64; 2]>,
}
struct Design {
    terms: Vec<Term>,
    branches: Vec<Branch>,
}
impl Design {
    fn cost(&self) -> f64 {
        self.branches.iter().map(|b| b.net.cost).sum()
    }
}

/// Why there is no network: dB short (infinite when unknown), no way for a cable, longest run over the limit.
#[derive(Clone)]
struct Miss {
    short: f64,
    blocked: bool,
    long: bool,
}

/// What every design has to keep to.
#[derive(Clone, Copy)]
struct Rules {
    min: f64,
    max: f64,
    max_run: f64,
}

/// The cheapest of several cable trees from one feed to these antennas.
fn tree_from(p: &Problem, at: usize, terms: &[Term], which: &[usize], rules: Rules, tried: &mut usize, others: &[[f64; 2]]) -> Result<Branch, Miss> {
    let feed = &p.feeds[at];
    let mut miss = Miss { short: f64::INFINITY, blocked: true, long: false };
    let mine: Vec<Term> = which.iter().map(|i| terms[*i].clone()).collect();
    let cells: Vec<usize> = mine.iter().filter_map(|t| p.grid.beside(t.pos, &p.walls)).collect();
    let mut best: Option<Branch> = None;
    for alpha in [0.0, 0.2, 0.35, 0.5, 0.7, 0.85, 1.0] {
        // parts already on the floor and those of the other feeds' trees keep their distance
        let avoid: Vec<[f64; 2]> = p.avoid.iter().chain(others.iter()).copied().collect();
        let Some(tree) = route(&p.grid, p.turn, feed.cell, &cells, alpha, &avoid, p.apart) else { continue };
        miss.blocked = false;
        let longest = tree.iter().filter(|t| t.term.is_some()).map(|t| t.run).fold(0.0, f64::max) + feed.extra;
        if longest > rules.max_run {
            miss.long = true;
            continue;
        }
        match equip(p, feed, &tree, &mine, rules.min, rules.max, tried) {
            Ok(net) => {
                if best.as_ref().map_or(true, |b| net.cost < b.net.cost - 1e-9) {
                    let joints = tree.iter().enumerate().filter(|(i, t)| *i >= 1 && t.children.len() > 1)
                        .flat_map(|(_, t)| { let c = p.grid.centre(t.cell); (0..t.children.len() - 1).map(move |k| [c[0] + APART_M * k as f64, c[1]]) }).collect();
                    best = Some(Branch { feed: at, terms: which.to_vec(), net, longest, joints });
                }
            }
            Err(s) => miss.short = miss.short.min(s),
        }
    }
    best.ok_or(miss)
}

/// Cables and equipment for these antennas from one feed, or shared between the feeds.
fn network(p: &Problem, terms: &[Term], rules: Rules, tried: &mut usize) -> Result<Design, Miss> {
    let all: Vec<usize> = (0..terms.len()).collect();
    let mut best: Option<Design> = None;
    let mut miss = Miss { short: f64::INFINITY, blocked: true, long: false };
    let mut note = |m: &Miss| {
        miss.short = miss.short.min(m.short);
        miss.blocked &= m.blocked;
        miss.long |= m.long;
    };
    for at in 0..p.feeds.len() {
        match tree_from(p, at, terms, &all, rules, tried, &[]) {
            Ok(b) => {
                if best.as_ref().map_or(true, |d| b.net.cost < d.cost() - 1e-9) {
                    best = Some(Design { terms: terms.to_vec(), branches: vec![b] });
                }
            }
            Err(m) => note(&m),
        }
    }
    if p.feeds.len() > 1 && terms.len() > 1 {
        match shared(p, terms, rules, tried) {
            Ok(d) => {
                if best.as_ref().map_or(true, |b| d.cost() < b.cost() - 1e-9) {
                    best = Some(d);
                }
            }
            Err(m) => note(&m),
        }
    }
    best.ok_or(miss)
}

/// The antennas shared between the feeds: each to the feed that reaches it with
/// the most power, then one by one from the feed that is short to the one with power to spare.
fn shared(p: &Problem, terms: &[Term], rules: Rules, tried: &mut usize) -> Result<Design, Miss> {
    let nf = p.feeds.len();
    let cells: Vec<usize> = terms.iter().filter_map(|t| p.grid.beside(t.pos, &p.walls)).collect();
    let weakest = |v: &[f64]| v.iter().copied().fold(f64::INFINITY, f64::min);
    let per_m = p.cables.iter().map(|c| c.per_m.iter().copied().fold(0.0, f64::max)).fold(f64::INFINITY, f64::min);
    // dB left at antenna t when feed f serves n antennas
    let left = |f: usize, t: usize, n: usize| weakest(&p.feeds[f].power) - per_m * (p.feeds[f].reach[cells[t]] + p.feeds[f].extra) - 10.5 * libm::log10(n.max(1) as f64);
    let mut own: Vec<usize> = vec![0; terms.len()];
    let mut n = vec![0usize; nf];
    for t in 0..terms.len() {
        let f = (0..nf).max_by(|a, b| left(*a, t, n[*a] + 1).total_cmp(&left(*b, t, n[*b] + 1))).unwrap_or(0);
        own[t] = f;
        n[f] += 1;
    }
    let group = |own: &[usize], f: usize| -> Vec<usize> { (0..own.len()).filter(|t| own[*t] == f).collect() };
    let mut made: Vec<Option<Result<Branch, Miss>>> = (0..nf).map(|_| None).collect();
    let mut best_miss = Miss { short: f64::INFINITY, blocked: false, long: false };
    let mut seen = std::collections::HashSet::new();
    for _ in 0..terms.len() * 2 {
        if !seen.insert(own.clone()) {
            break;
        }
        for f in 0..nf {
            if made[f].is_none() {
                let g = group(&own, f);
                if !g.is_empty() {
                    let others: Vec<[f64; 2]> = made.iter().enumerate().filter(|(o, _)| *o != f)
                        .filter_map(|(_, m)| m.as_ref().and_then(|m| m.as_ref().ok())).flat_map(|b| b.joints.iter().copied()).collect();
                    made[f] = Some(tree_from(p, f, terms, &g, rules, tried, &others));
                }
            }
        }
        let bad: Vec<(usize, Miss)> = made.iter().enumerate().filter_map(|(f, m)| m.as_ref().and_then(|m| m.as_ref().err().map(|e| (f, e.clone())))).collect();
        if bad.is_empty() {
            let branches = made.into_iter().flatten().filter_map(|m| m.ok()).collect();
            return Ok(Design { terms: terms.to_vec(), branches });
        }
        let worst = bad.iter().max_by(|a, b| a.1.short.total_cmp(&b.1.short)).unwrap();
        if worst.1.short < best_miss.short {
            best_miss = worst.1.clone();
        }
        let from = worst.0;
        let count = |f: usize| own.iter().filter(|o| **o == f).count();
        // the antenna and feed with the most left after the move
        let mut step: Option<(f64, usize, usize)> = None;
        for t in group(&own, from) {
            for f in (0..nf).filter(|f| *f != from) {
                let gain = left(f, t, count(f) + 1) - left(from, t, count(from));
                if step.map_or(true, |s| gain > s.0) {
                    step = Some((gain, t, f));
                }
            }
        }
        let Some((_, t, f)) = step else { break };
        own[t] = f;
        made[from] = None;
        made[f] = None;
    }
    Err(best_miss)
}

// ---------------------------------------------------------------- answer

struct Out {
    parts: Vec<Value>,
    edges: Vec<Value>,
    eirp: Vec<Vec<f64>>,
    metres: f64,
}
type Cable<'a> = Option<(usize, f64, &'a [[f64; 2]])>;

/// The bends of a cable, every leg longer than a metre along the walls: a
/// slanted one (the feed or an antenna off the grid) gets a corner.
fn bends(p: &Problem, from: [f64; 2], pts: &[[f64; 2]]) -> Vec<[f64; 2]> {
    let mut all = vec![from];
    all.extend(unslanted(p, from, pts));
    all.push(pts[pts.len() - 1]);
    let walls = |a: [f64; 2], b: [f64; 2]| p.walls.iter().filter(|w| crosses(a, b, w)).count();
    let mut out = vec![all[0]];
    for b in all.into_iter().skip(1) {
        let a = out[out.len() - 1];
        if (a[0] - b[0]).abs().min((a[1] - b[1]).abs()) > 0.05 && dist(a, b) > 1.0 {
            let corner = [[a[0], b[1]], [b[0], a[1]]].into_iter().min_by_key(|c| walls(a, *c) + walls(*c, b)).unwrap();
            if walls(a, corner) + walls(corner, b) <= walls(a, b) {
                out.push(corner);
            }
        }
        out.push(b);
    }
    out.pop();
    out.remove(0);
    out
}

/// The bends of a cable whose part stands beside the junction it was planned
/// from (two parts at one junction): the first leg moves along with the part, or
/// the cable goes over the junction, so no leg is slanted.
fn unslanted(p: &Problem, from: [f64; 2], pts: &[[f64; 2]]) -> Vec<[f64; 2]> {
    let mut inner: Vec<[f64; 2]> = if pts.len() > 2 { pts[1..pts.len() - 1].to_vec() } else { vec![] };
    if dist(from, pts[0]) < 0.05 || (pts[1][1] - from[1]).abs() < 1e-6 {
        return inner;
    }
    // parts are moved along x: only a first leg along z is slanted
    let leg = |a: [f64; 2], b: [f64; 2]| p.walls.iter().filter(|w| crosses(a, b, w)).count();
    if inner.len() > 1 && (inner[0][0] - pts[0][0]).abs() < 1e-6 {
        let moved = [from[0], inner[0][1]];
        let open = p.grid.nearest(moved).map_or(false, |c| dist(p.grid.centre(c), moved) <= p.grid.cell);
        if open && leg(from, moved) + leg(moved, inner[1]) <= leg(pts[0], inner[0]) + leg(inner[0], inner[1]) {
            inner[0] = moved;
            return inner;
        }
    }
    inner.insert(0, pts[0]);
    inner
}

/// Write what option `at` is, with `power` going into it.
#[allow(clippy::too_many_arguments)]
fn walk(p: &Problem, net: &Net, which: &[usize], terms: &[Term], o: &mut Out, at: usize, power: &[f64], from: (&str, &str, [f64; 2]), cable: Cable) {
    let link = |o: &mut Out, to: &str| {
        if let Some((c, len, pts)) = cable {
            o.metres += len;
            o.edges.push(json!({ "from": from.0, "port": from.1, "to": to, "cableId": p.cables[c].id, "lengthM": len, "points": bends(p, from.2, pts) }));
        }
    };
    match &net.arena[at].choice {
        Choice::Leaf(t) => {
            let t = which[*t];
            link(o, &format!("a{t}"));
            o.eirp[t] = power.iter().zip(&p.models[terms[t].aim.model].gain).map(|(p, g)| p + g).collect();
        }
        Choice::Run { cable: c, length, points, child } => {
            let next: Vec<f64> = power.iter().enumerate().map(|(b, w)| w - p.cables[*c].per_m[b] * length - p.cables[*c].base[b]).collect();
            walk(p, net, which, terms, o, *child, &next, from, Some((*c, *length, points)));
        }
        Choice::Split { part, at: place, children } => {
            let id = format!("p{}", o.parts.len());
            let spec = &p.parts[*part];
            o.parts.push(json!({ "id": id, "type": if spec.coupler { "coupler" } else if spec.ways == 1 { "attenuator" } else { "splitter" }, "partId": spec.id, "x": place[0], "z": place[1], "inputDbm": power }));
            link(o, &id);
            for (k, c) in children.iter().enumerate() {
                let port = if spec.coupler { ["through", "tap"][k].to_string() } else { format!("out{}", k + 1) };
                let next: Vec<f64> = power.iter().zip(&spec.loss[k]).map(|(w, l)| w - l).collect();
                walk(p, net, which, terms, o, *c, &next, (&id, &port, *place), None);
            }
        }
    }
}

fn per(v: &Value, k: &str, nb: usize) -> Result<Vec<f64>, String> {
    let a = nums(v.get(k));
    if a.len() == nb {
        Ok(a)
    } else {
        Err(format!("autoDesign: {k} needs one value per band"))
    }
}

fn read_grid(req: &Value, walls: &[Wall]) -> Result<Grid, String> {
    let g = req.get("grid").ok_or("autoDesign: grid is required")?;
    let (nx, nz) = (f(g, "nx").unwrap_or(0.0) as usize, f(g, "nz").unwrap_or(0.0) as usize);
    let flags = |k: &str| -> Vec<bool> {
        let mut v: Vec<bool> = nums(g.get(k)).iter().map(|x| *x != 0.0).collect();
        v.resize(nx * nz, false);
        v
    };
    let cell = f(g, "cellM").unwrap_or(0.5);
    let mut grid = Grid { x0: f(g, "x0").unwrap_or(0.0), z0: f(g, "z0").unwrap_or(0.0), cell, nx, nz, open: flags("open"), tray: flags("tray"), right: vec![], down: vec![] };
    let cross = f(req, "wallCrossingM").unwrap_or(5.0);
    let costs = |down: bool| -> Vec<f64> {
        (0..nx * nz)
            .map(|c| {
                let next = if down { c + nx } else { c + 1 };
                if (if down { c / nx + 1 >= nz } else { c % nx + 1 >= nx }) || !grid.open[c] || !grid.open[next] {
                    return f64::INFINITY;
                }
                let (a, b) = (grid.centre(c), grid.centre(next));
                let mut hits = 0.0;
                for w in walls.iter().filter(|w| crosses(a, b, w)) {
                    if w.blocked {
                        return f64::INFINITY;
                    }
                    hits += 1.0;
                }
                cell * if grid.tray[c] && grid.tray[next] { 0.5 } else { 1.0 } + hits * cross
            })
            .collect()
    };
    let (right, down) = (costs(false), costs(true));
    grid.right = right;
    grid.down = down;
    Ok(grid)
}

fn read_problem(req: &Value, rsrp: f64) -> Result<Problem, String> {
    let bands = list(req, "bands");
    let nb = bands.len();
    if nb == 0 {
        return Err("autoDesign: at least one band is required".into());
    }
    let mut walls = vec![];
    for w in list(req, "walls") {
        walls.push(Wall { a: pt(&w["a"]), b: pt(&w["b"]), loss: per(w, "lossDb", nb)?, blocked: w.get("blocked").and_then(Value::as_bool).unwrap_or(false) });
    }
    let mut models = vec![];
    for m in list(req, "models") {
        let v: Vec<Vec<f64>> = list(m, "vertical").iter().map(|v| nums(Some(v))).collect();
        if v.len() != nb {
            return Err("autoDesign: a vertical pattern per band is required".into());
        }
        let h: Vec<Vec<f64>> = list(m, "horizontal").iter().map(|h| nums(Some(h))).collect();
        if !h.is_empty() && (h.len() != nb || h.iter().any(|h| h.len() != 360)) {
            return Err("autoDesign: a panel needs a horizontal pattern (360 values) per band".into());
        }
        let cap = if h.is_empty() { vec![f64::INFINITY; nb] } else { per(m, "maxAttDb", nb)? };
        models.push(Model { gain: per(m, "gainDbi", nb)?, v, h, cap });
    }
    if models.is_empty() {
        return Err("autoDesign: an antenna model is required".into());
    }
    let mut cables = vec![];
    for c in list(req, "cables") {
        cables.push(CableType {
            id: text(c, "id"),
            per_m: per(c, "lossPerM", nb)?,
            base: per(c, "baseDb", nb)?,
            cost: f(c, "cost").unwrap_or(1.0),
            max_run: f(c, "maxRunM").filter(|m| *m > 0.0).unwrap_or(f64::INFINITY),
        });
    }
    if cables.is_empty() {
        return Err("No cable type has loss values for every band.".into());
    }
    let watts = |v: &Value| f(v, "maxPowerW").unwrap_or(f64::INFINITY);
    let mut parts = vec![];
    for c in list(req, "splitters") {
        let ways = f(c, "ways").unwrap_or(2.0) as usize;
        parts.push(Part { id: text(c, "id"), coupler: false, ways, max_w: watts(c), loss: vec![per(c, "lossDb", nb)?; ways] });
    }
    for c in list(req, "couplers") {
        parts.push(Part { id: text(c, "id"), coupler: true, ways: 2, max_w: watts(c), loss: vec![per(c, "throughDb", nb)?, per(c, "tapDb", nb)?] });
    }
    let cells: Vec<[f64; 3]> = list(req, "cells")
        .iter()
        .map(|c| nums(Some(c)))
        .filter(|a| a.len() == 3)
        .map(|a| [a[0], a[1], a[2]])
        .collect();
    if cells.is_empty() {
        return Err("There is no floor area to cover.".into());
    }
    // rooms with their own coverage requirement: the room of each cell
    let cell_room: Vec<i32> = {
        let v = nums(req.get("cellRoom"));
        if v.len() == cells.len() { v.iter().map(|x| if *x >= 0.0 { *x as i32 } else { -1 }).collect() } else { vec![-1; cells.len()] }
    };
    let mut room_area = vec![0.0; (cell_room.iter().copied().max().unwrap_or(-1) + 1).max(0) as usize];
    for (i, r) in cell_room.iter().enumerate() {
        if *r >= 0 {
            room_area[*r as usize] += cells[i][2];
        }
    }
    let mut pads = vec![];
    for c in list(req, "attenuators") {
        pads.push(parts.len());
        parts.push(Part { id: text(c, "id"), coupler: false, ways: 1, max_w: watts(c), loss: vec![per(c, "lossDb", nb)?] });
    }
    let grid = read_grid(req, &walls)?;
    let mut feeds = vec![];
    for v in list(req, "feeds") {
        let pos = [f(v, "x").unwrap_or(0.0), f(v, "z").unwrap_or(0.0)];
        let cell = grid.nearest(pos).ok_or("There is no way for a cable on this floor.")?;
        let power = per(v, "powerDbm", nb)?;
        let watts = power.iter().map(|p| libm::pow(10.0, (p - 30.0) / 10.0)).sum();
        feeds.push(Feed { key: text(v, "key"), power, watts, pos, extra: f(v, "extraM").unwrap_or(0.0), cell, reach: grid.reach(cell) });
    }
    if feeds.is_empty() {
        return Err("autoDesign: a feed is required".into());
    }
    Ok(Problem {
        nb,
        feeds,
        freq: bands.iter().map(|b| f(b, "freqMHz").unwrap_or(1000.0)).collect(),
        offset: bands.iter().map(|b| f(b, "offsetDb").unwrap_or(0.0)).collect(),
        target: rsrp,
        total_area: cells.iter().map(|c| c[2]).sum(),
        cells,
        cell_room,
        room_area,
        dh: f(req, "heightAboveReceiverM").unwrap_or(1.5),
        fill: f(req, "fillDb").unwrap_or(0.0),
        walls,
        models,
        cables,
        parts,
        pads,
        grid,
        turn: f(req, "turnM").unwrap_or(1.0),
        apart: req.get("target").and_then(|t| f(t, "partSpacingM")).unwrap_or(BRANCH_APART_M).max(0.0),
        avoid: list(req, "keepClear").iter().map(|v| [f(v, "x").unwrap_or(0.0), f(v, "z").unwrap_or(0.0)]).collect(),
        part_cost: f(req, "partCost").unwrap_or(8.0),
        antenna_cost: f(req, "antennaCost").unwrap_or(30.0),
    })
}

/// What a finished network gives, with the EIRP each antenna really gets.
struct Eval {
    /// covered share of the floor, all bands (%)
    all: f64,
    per_band: Vec<f64>,
    /// covered share of each room (%)
    rooms: Vec<f64>,
    /// widest EIRP spread between antennas in one band (dB)
    spread: f64,
}

/// Walk the network and measure the coverage it really gives (floor and rooms).
fn evaluate(p: &Problem, d: &Design, base: &[bool]) -> (Out, Eval) {
    let nb = p.nb;
    let mut w = Out { parts: vec![], edges: vec![], eirp: vec![vec![]; d.terms.len()], metres: 0.0 };
    for b in &d.branches {
        let feed = &p.feeds[b.feed];
        walk(p, &b.net, &b.terms, &d.terms, &mut w, b.net.root, &feed.power, (&feed.key, "", feed.pos), None);
    }
    let mut tmp = vec![0.0; nb];
    let mut per_band = vec![0.0; nb];
    let mut all = 0.0;
    let mut rooms = vec![0.0; p.room_area.len()];
    for (i, c) in p.cells.iter().enumerate() {
        let mut ok = vec![base[i]; nb];
        for (k, t) in d.terms.iter().enumerate() {
            if ok.iter().all(|x| *x) {
                break;
            }
            p.need(t.pos, t.aim, *c, f64::INFINITY, &mut tmp);
            for b in 0..nb {
                ok[b] |= w.eirp[k].get(b).map_or(false, |e| tmp[b] <= *e);
            }
        }
        for b in 0..nb {
            per_band[b] += if ok[b] { c[2] } else { 0.0 };
        }
        if ok.iter().all(|x| *x) {
            all += c[2];
            if let Some(r) = p.cell_room.get(i).filter(|r| **r >= 0) {
                rooms[*r as usize] += c[2];
            }
        }
    }
    let mut spread: f64 = 0.0;
    for b in 0..nb {
        let v: Vec<f64> = w.eirp.iter().filter_map(|e| e.get(b).copied()).collect();
        if v.len() > 1 {
            spread = spread.max(v.iter().copied().fold(f64::NEG_INFINITY, f64::max) - v.iter().copied().fold(f64::INFINITY, f64::min));
        }
    }
    let share = |a: f64| 100.0 * a / p.total_area;
    let rooms = rooms.iter().zip(&p.room_area).map(|(a, t)| if *t > 0.0 { 100.0 * a / t } else { 100.0 }).collect();
    (w, Eval { all: share(all), per_band: per_band.iter().map(|a| share(*a)).collect(), rooms, spread })
}

/// The requirements, in the order a design is judged.
#[derive(Clone, Copy)]
struct Goal {
    pct: f64,
    /// every room at least this share (%), when asked
    room_pct: Option<f64>,
    /// the EIRP window: antennas within this many dB of each other, when asked
    balance: Option<f64>,
}

/// Score of a design, smaller is better, compared key by key:
/// [above the maximum EIRP, a hard requirement failed, how far short, EIRP spread beyond the window, cost].
/// A cheaper design never makes up for a failed requirement.
fn score(g: &Goal, e: &Eval, cost: f64, over: bool) -> [f64; 5] {
    let mut short = (g.pct - e.all).max(0.0);
    if let Some(r) = g.room_pct {
        short += e.rooms.iter().map(|c| (r - c).max(0.0)).sum::<f64>() / e.rooms.len().max(1) as f64;
    }
    let failed = short > 0.01;
    let excess = g.balance.map_or(0.0, |w| (e.spread - w).max(0.0));
    [over as u8 as f64, failed as u8 as f64, if failed { short } else { 0.0 }, excess, cost]
}

/// a better than b (coverage within 0.05 %, spread within 0.25 dB count as equal)
fn better(a: &[f64; 5], b: &[f64; 5]) -> bool {
    let tol = [0.0, 0.0, 0.05, 0.25, 1e-9];
    for i in 0..5 {
        if (a[i] - b[i]).abs() > tol[i] {
            return a[i] < b[i];
        }
    }
    false
}

pub fn design(req: &Value, progress: &mut dyn FnMut(usize)) -> Result<Value, String> {
    let t = req.get("target").cloned().unwrap_or(json!({}));
    let min = f(&t, "minEirpDbm").ok_or("autoDesign: minEirpDbm is required")?;
    let max = f(&t, "maxEirpDbm").unwrap_or(f64::INFINITY);
    let pct = f(&t, "coveragePct").ok_or("autoDesign: coveragePct is required")?.clamp(0.0, 100.0);
    let spacing = f(&t, "minSpacingM").unwrap_or(0.0).max(0.0);
    let max_antennas = f(&t, "maxAntennas").map_or(200, |n| n.max(1.0) as usize);
    let max_run = f(&t, "maxRunM").unwrap_or(f64::INFINITY);
    if max < min {
        return Err("The maximum EIRP is below the minimum.".into());
    }
    let p = read_problem(req, f(&t, "rsrpDbm").ok_or("autoDesign: rsrpDbm is required")?)?;
    let nb = p.nb;
    let goal_of = Goal { pct, room_pct: f(&t, "roomMinPct").map(|v| v.clamp(0.0, 100.0)), balance: f(&t, "balanceDb").filter(|v| *v >= 0.0) };
    // the area each room must have covered (none without a room requirement)
    let room_goal: Vec<f64> = p.room_area.iter().map(|a| goal_of.room_pct.map_or(0.0, |r| a * r / 100.0)).collect();
    let top = if max.is_finite() { max } else { min + 18.0 };

    // cells the antennas that stay already cover, and antennas the user placed (to be fed)
    let mut tmp = vec![0.0; nb];
    let mut base = vec![false; p.cells.len()];
    let mut keep = vec![];
    for a in list(req, "existing") {
        let at = [f(a, "x").unwrap_or(0.0), f(a, "z").unwrap_or(0.0)];
        keep.push(at);
        let (eirp, aim) = (per(a, "eirpDbm", nb)?, aim(a));
        for (i, c) in p.cells.iter().enumerate() {
            if !base[i] {
                p.need(at, aim, *c, f64::INFINITY, &mut tmp);
                base[i] = (0..nb).all(|b| tmp[b] <= eirp[b]);
            }
        }
    }
    let placed: Vec<Term> = list(req, "placed")
        .iter()
        .map(|a| Term { pos: [f(a, "x").unwrap_or(0.0), f(a, "z").unwrap_or(0.0)], aim: aim(a), id: Some(text(a, "id")) })
        .collect();
    // also place antennas where the placed ones leave a gap
    let fill = req.get("fill").and_then(Value::as_bool).unwrap_or(false);

    let mut tried = 0usize;
    let mut levels = vec![];
    let mut found: Option<(Design, f64)> = None;
    let mut status = "ok";
    let mut short: Option<f64> = None;
    let mut max_missed = false;
    let mut wanted = placed.len();
    let mut why: Option<Miss> = None;
    let mut alternative: Option<Value> = None;
    // within the maximum when that can be done, otherwise above it and said so
    let net = |terms: &[Term], e: f64, tried: &mut usize| -> Result<(Design, bool), Miss> {
        match network(&p, terms, Rules { min: e, max, max_run }, tried) {
            Ok(d) => Ok((d, false)),
            Err(m) if max.is_finite() && !m.blocked && (m.short <= 1e-9 || !m.short.is_finite()) => network(&p, terms, Rules { min: e, max: f64::INFINITY, max_run }, tried).map(|d| (d, true)),
            Err(m) => Err(m),
        }
    };

    // the weakest design the power allows, so the user sees what the feed can give
    let weaker = |m: &Miss, tried: &mut usize| -> Option<(Design, f64)> {
        let mut e = min - m.short - 0.01;
        while m.short.is_finite() && e > min - m.short - 6.0 {
            if let Ok(d) = network(&p, &placed, Rules { min: e, max: f64::INFINITY, max_run }, tried) {
                return Some((d, e));
            }
            e -= 0.5;
        }
        None
    };

    if !placed.is_empty() && !fill {
        // antennas that stay where they are: coverage depends only on their power,
        // so every EIRP level the feed allows is designed and judged like any design
        let mut best: Option<([f64; 5], Design, f64, bool)> = None;
        let mut rows: Vec<Value> = vec![];
        let mut e = min;
        while e <= top + 1e-9 {
            match net(&placed, e, &mut tried) {
                Ok((d, over)) => {
                    let (_, ev) = evaluate(&p, &d, &base);
                    let s = score(&goal_of, &ev, d.cost(), over);
                    rows.push(json!({ "eirpDbm": e, "antennas": placed.len(), "coveragePct": ev.all, "cost": d.cost() }));
                    if best.as_ref().map_or(true, |b| better(&s, &b.0)) {
                        best = Some((s, d, e, over));
                    }
                }
                Err(m) => {
                    rows.push(json!({ "eirpDbm": e, "antennas": placed.len(), "shortDb": jnum(m.short.is_finite().then_some(m.short)) }));
                    if e == min {
                        why = Some(m);
                    }
                    break; // more EIRP needs more power: no higher level works either
                }
            }
            e += 1.5;
            progress(tried);
        }
        levels = rows;
        match best {
            Some((s, d, e, over)) => {
                max_missed = over;
                found = Some((d, e));
                if s[1] > 0.0 {
                    status = "coverage";
                }
            }
            None => {
                let m = why.clone().unwrap_or(Miss { short: f64::INFINITY, blocked: false, long: false });
                status = "power";
                short = m.short.is_finite().then_some(m.short);
                found = weaker(&m, &mut tried);
            }
        }
    } else {
        // [x, z] for the first model, or [x, z, model, azimuth in degrees, 1 when kept for the zone]
        let rows: Vec<Vec<f64>> = list(req, "candidates").iter().map(|c| nums(Some(c))).filter(|c| c.len() > 1).collect();
        let cand: Vec<[f64; 2]> = rows.iter().map(|c| [c[0], c[1]]).collect();
        let aims: Vec<Aim> = rows.iter().map(|c| Aim { model: c.get(2).map_or(0, |m| *m as usize), az: c.get(3).copied().unwrap_or(0.0).to_radians(), tilt: 0.0 }).collect();
        let kind: Vec<usize> = aims.iter().map(|a| a.model).collect();
        if kind.iter().any(|m| *m >= p.models.len()) {
            return Err("autoDesign: a place has an unknown antenna model".into());
        }
        if cand.is_empty() {
            return Err("There is no allowed place for an antenna on this floor.".into());
        }
        let mut need: Vec<Vec<f32>> = Vec::with_capacity(cand.len());
        for (i, c) in cand.iter().enumerate() {
            let row = p.cells.iter().map(|x| {
                let n = p.need(*c, aims[i], *x, top, &mut tmp);
                if n.is_finite() { n as f32 } else { FAR }
            });
            need.push(row.collect());
            if i % 16 == 0 {
                progress(i);
            }
        }
        let goal = p.total_area * pct / 100.0;
        keep.extend(placed.iter().map(|t| t.pos));
        // what the placed antennas cover at an EIRP
        let fixed: Vec<Vec<f64>> = placed.iter().map(|t| p.cells.iter().map(|c| p.need(t.pos, t.aim, *c, f64::INFINITY, &mut tmp)).collect()).collect();
        // rooms the user keeps for some antennas (panels in a corridor): those places serve them first, the others the rest
        let own: Vec<bool> = rows.iter().map(|c| c.get(4).map_or(false, |z| *z != 0.0)).collect();
        let others: Vec<bool> = own.iter().map(|z| !z).collect();
        let zone: Vec<[f64; 3]> = p.cells.iter().zip(list(req, "zone")).map(|(c, z)| [c[0], c[1], if z.as_f64() == Some(1.0) { c[2] } else { 0.0 }]).collect();
        let zone_area: f64 = zone.iter().map(|c| c[2]).sum();
        let place = |e: f64| -> (Vec<usize>, f64, bool) {
            let mut base: Vec<bool> = base.iter().enumerate().map(|(i, b)| *b || fixed.iter().any(|n| n[i] <= e)).collect();
            let mut keep = keep.clone();
            let max = max_antennas.saturating_sub(placed.len());
            let mut first = vec![];
            if zone_area > 0.0 && zone.len() == p.cells.len() {
                first = Placer { cand: &cand, kind: &kind, open: &own, need: &need, area: &zone, total: zone_area, base: &base, keep: &keep, spacing, max, target: zone_area * pct / 100.0, room: &[], room_goal: &[] }.place(e).0;
                for &c in &first {
                    keep.push(cand[c]);
                    base.iter_mut().zip(&need[c]).for_each(|(b, n)| *b |= *n <= e as f32);
                }
            }
            let (rest, got, rooms_ok) = Placer { cand: &cand, kind: &kind, open: &others, need: &need, area: &p.cells, total: p.total_area, base: &base, keep: &keep, spacing, max: max - first.len(), target: goal, room: &p.cell_room, room_goal: &room_goal }.place(e);
            first.extend(rest);
            (first, got, rooms_ok)
        };
        // the antennas to feed: those the user placed, then the new ones
        let terms = |c: &[usize]| -> Vec<Term> { placed.iter().cloned().chain(c.iter().map(|i| Term { pos: cand[*i], aim: aims[*i], id: None })).collect() };
        let already: f64 = base.iter().zip(&p.cells).filter(|(b, _)| **b).map(|(_, c)| c[2]).sum();
        if placed.is_empty() && already >= goal - 1e-9 {
            return Ok(json!({ "status": "covered", "coveragePct": 100.0 * already / p.total_area }));
        }
        // the antennas at every level first: that is quick, the equipment is not
        let mut steps: Vec<(f64, Vec<usize>, f64)> = vec![];
        let mut e = min;
        while e <= top + 1e-9 {
            let (chosen, got, rooms_ok) = place(e);
            // a level whose places miss a room requirement counts as missing the coverage
            steps.push((e, chosen, if rooms_ok { got } else { got.min(goal - 1e-6) }));
            e += 1.5;
            progress(steps.len());
        }
        let first = steps[0].1.clone();
        wanted = placed.len() + first.len();
        // fewest antennas first; levels that miss the coverage only when nothing else works
        let mut order: Vec<usize> = (0..steps.len()).collect();
        order.sort_by(|a, b| {
            let (x, y) = (&steps[*a], &steps[*b]);
            let (mx, my) = (x.2 >= goal - 1e-9, y.2 >= goal - 1e-9);
            my.cmp(&mx).then(if mx { x.1.len().cmp(&y.1.len()) } else { y.2.total_cmp(&x.2) }).then(a.cmp(b))
        });
        let mut best: Option<[f64; 5]> = None;
        let feasible = |b: &Option<[f64; 5]>| b.map_or(false, |s| s[0] == 0.0 && s[1] == 0.0);
        let mut rows: Vec<Value> = steps.iter().map(|s| json!({ "eirpDbm": s.0, "antennas": placed.len() + s.1.len(), "coveragePct": 100.0 * s.2 / p.total_area })).collect();
        for i in order {
            let (e, chosen, got) = &steps[i];
            let meets = *got >= goal - 1e-9;
            let n = placed.len() + chosen.len();
            if n == 0 || (found.is_some() && feasible(&best) && !meets) {
                continue;
            }
            // a quarter more antennas also need more parts and cable: never cheaper
            if let Some((d, _)) = &found {
                if feasible(&best) && !max_missed && n as f64 >= 1.25 * d.terms.len() as f64 && n > d.terms.len() + 1 {
                    continue;
                }
            }
            match net(&terms(chosen), *e, &mut tried) {
                Ok((d, over)) => {
                    rows[i]["cost"] = json!(d.cost());
                    // judged on what the network really gives: requirements, then balance, then cost
                    let (_, ev) = evaluate(&p, &d, &base);
                    rows[i]["coverageRealPct"] = json!(ev.all);
                    let s = score(&goal_of, &ev, d.cost(), over);
                    if best.map_or(true, |b| better(&s, &b)) {
                        best = Some(s);
                        max_missed = over;
                        found = Some((d, *e));
                    }
                }
                Err(m) => {
                    rows[i]["shortDb"] = jnum(m.short.is_finite().then_some(m.short));
                    if i == 0 {
                        short = m.short.is_finite().then_some(m.short);
                    }
                    if i == 0 || why.is_none() {
                        why = Some(m);
                    }
                }
            }
            progress(tried + cand.len());
        }
        levels = rows;
        if found.is_some() {
            short = None;
        }
        if found.is_none() && (!first.is_empty() || !placed.is_empty()) {
            // not enough power for the antennas needed: the most the feed can carry
            status = "power";
            let (mut lo, mut hi) = (0usize, first.len());
            while lo + 1 < hi {
                let k = (lo + hi) / 2;
                match net(&terms(&first[..k]), min, &mut tried) {
                    Ok((d, over)) => {
                        lo = k;
                        max_missed = over;
                        found = Some((d, min));
                    }
                    Err(_) => hi = k,
                }
                progress(tried + cand.len());
            }
            if found.is_none() && !placed.is_empty() {
                // not even one more: the placed ones alone
                found = match net(&placed, min, &mut tried) {
                    Ok((d, over)) => {
                        max_missed = over;
                        Some((d, min))
                    }
                    Err(m) => weaker(&m, &mut tried),
                };
            }
            // the strongest EIRP this feed can give a full design with
            let mut e = min - 1.0;
            // a lower EIRP needs more antennas: past twice the antennas asked for it is no alternative
            // (and the equipment search for hundreds of antennas would not end)
            let most = (2 * wanted).max(placed.len() + 4);
            while e > min - 20.0 && alternative.is_none() {
                let (chosen, got, rooms_ok) = place(e);
                if placed.len() + chosen.len() > most {
                    break;
                }
                if got >= goal - 1e-9 && rooms_ok {
                    if let Ok((d, _)) = net(&terms(&chosen), e, &mut tried) {
                        alternative = Some(json!({ "minEirpDbm": e, "antennas": d.terms.len(), "coveragePct": 100.0 * got / p.total_area }));
                    }
                }
                progress(tried + cand.len());
                e -= 1.0;
            }
        } else if !feasible(&best) {
            status = "coverage";
        }
    }
    if let (None, Some(m)) = (&found, &why) {
        if m.blocked {
            status = "route";
        } else if m.long && !m.short.is_finite() {
            status = "length";
        }
    }

    let mut out = json!({ "status": status, "shortDb": jnum(short), "wantedAntennas": wanted, "maxEirpMissed": max_missed, "levels": levels, "evaluated": tried, "alternative": alternative });
    if let Some((d, e)) = &found {
        // coverage with the EIRP each antenna really gets
        let (w, ev) = evaluate(&p, d, &base);
        let s = score(&goal_of, &ev, d.cost(), max_missed);
        out["design"] = json!({
            "designEirpDbm": e,
            "antennas": d.terms.iter().enumerate().map(|(k, t)| json!({ "id": format!("a{k}"), "placedId": t.id, "x": t.pos[0], "z": t.pos[1], "model": t.aim.model, "azimuthDeg": t.aim.az.to_degrees(), "eirpDbm": w.eirp[k] })).collect::<Vec<_>>(),
            "parts": w.parts, "cables": w.edges, "cableM": w.metres, "longestRunM": d.branches.iter().map(|b| b.longest).fold(0.0, f64::max), "cost": d.cost(),
            "coveragePct": ev.all,
            "coveragePerBand": ev.per_band,
            "roomCoveragePct": ev.rooms,
            "eirpSpreadDb": ev.spread,
        });
        // every hard requirement (floor coverage and each room) decides the status
        if status == "ok" && s[1] > 0.0 {
            out["status"] = json!("coverage");
        }
    }
    Ok(out)
}

/// The parts and antennas a cable from one port can go to, best first: those
/// that keep the minimum EIRP, nearest first; then the ones that fall short, by how little.
/// `{ minEirpDbm, options: [{ key, lengthM, eirpDbm? }] }` -> `{ options: [{ key, lengthM, marginDb, meets }] }`
pub fn rank_connections(req: &Value) -> Result<Value, String> {
    let min = f(req, "minEirpDbm");
    let mut rows: Vec<(bool, f64, String, f64, Option<f64>)> = list(req, "options")
        .iter()
        .map(|o| {
            let len = f(o, "lengthM").unwrap_or(f64::INFINITY);
            let margin = f(o, "eirpDbm").zip(min).map(|(e, m)| e - m);
            let weak = margin.map_or(false, |m| m < -1e-9);
            (weak, if weak { -margin.unwrap_or(0.0) } else { len }, text(o, "key"), len, margin)
        })
        .collect();
    rows.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)).then(a.2.cmp(&b.2)));
    Ok(json!({ "options": rows.iter().map(|r| json!({ "key": r.2, "lengthM": jnum(Some(r.3)), "marginDb": jnum(r.4), "meets": !r.0 })).collect::<Vec<_>>() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn room(w: f64, d: f64, feed: f64) -> Value {
        let (nx, nz) = (w as usize, d as usize);
        let mut cells = vec![];
        let mut cand = vec![];
        for z in 0..nz {
            for x in 0..nx {
                cells.push(json!([x as f64 + 0.5, z as f64 + 0.5, 1.0]));
                if x % 2 == 1 && z % 2 == 1 {
                    cand.push(json!([x as f64 + 0.5, z as f64 + 0.5]));
                }
            }
        }
        json!({
            "bands": [{ "freqMHz": 1800.0, "offsetDb": 30.8 }],
            "target": { "rsrpDbm": -85.0, "coveragePct": 95.0, "minEirpDbm": 5.0, "minSpacingM": 5.0 },
            "cells": cells, "candidates": cand, "heightAboveReceiverM": 1.5,
            "walls": (1..(nx / 10)).map(|k| json!({ "a": [k as f64 * 10.0, 0.0], "b": [k as f64 * 10.0, d - 3.0], "lossDb": [8.0] })).collect::<Vec<_>>(),
            "models": [{ "gainDbi": [3.0], "vertical": [vec![0.0; 181]] }],
            "cables": [{ "id": "half", "lossPerM": [0.11], "baseDb": [0.1], "cost": 1.0 }, { "id": "seven", "lossPerM": [0.06], "baseDb": [0.1], "cost": 2.0 }],
            "splitters": [{ "id": "s2", "ways": 2, "lossDb": [3.3] }, { "id": "s3", "ways": 3, "lossDb": [5.1] }],
            "couplers": [{ "id": "c6", "throughDb": [1.6], "tapDb": [6.0] }, { "id": "c10", "throughDb": [0.7], "tapDb": [10.0] }, { "id": "c15", "throughDb": [0.4], "tapDb": [15.0] }],
            "feeds": [{ "key": "f0", "x": 0.5, "z": d - 1.0, "powerDbm": [feed] }],
            "grid": { "x0": 0.0, "z0": 0.0, "cellM": 1.0, "nx": nx, "nz": nz, "open": vec![1; nx * nz], "tray": [] },
        })
    }
    fn run(v: &Value) -> Value {
        design(v, &mut |_| {}).unwrap()
    }
    fn antennas(r: &Value) -> &Vec<Value> {
        r["design"]["antennas"].as_array().unwrap()
    }

    #[test]
    fn nearby_branch_points_become_one_bigger_splitter() {
        let mut v = room(60.0, 20.0, 30.0);
        v["splitters"] = json!([{ "id": "s2", "ways": 2, "lossDb": [3.3] }, { "id": "s4", "ways": 4, "lossDb": [6.8] }]);
        v["couplers"] = json!([]);
        v["placed"] = json!([{ "id": "A1", "x": 27.5, "z": 7.5, "model": 0 }, { "id": "A2", "x": 33.5, "z": 7.5, "model": 0 },
                             { "id": "A3", "x": 27.5, "z": 13.5, "model": 0 }, { "id": "A4", "x": 33.5, "z": 13.5, "model": 0 }]);
        let r = run(&v);
        let parts: Vec<&str> = r["design"]["parts"].as_array().unwrap().iter().map(|p| p["partId"].as_str().unwrap()).collect();
        assert_eq!(parts, vec!["s4"], "{r}");
        assert!(antennas(&r).iter().all(|a| a["eirpDbm"][0].as_f64().unwrap() >= 5.0 - 1e-6));
    }

    #[test]
    fn meets_every_requirement_and_every_port_is_used_once() {
        let r = run(&room(60.0, 20.0, 25.0));
        assert_eq!(r["status"], "ok", "{r}");
        let d = &r["design"];
        assert!(d["coveragePct"].as_f64().unwrap() >= 95.0);
        let ants = antennas(&r);
        for (i, a) in ants.iter().enumerate() {
            assert!(a["eirpDbm"][0].as_f64().unwrap() >= 5.0 - 1e-6);
            for b in &ants[i + 1..] {
                let at = |v: &Value| [v["x"].as_f64().unwrap(), v["z"].as_f64().unwrap()];
                assert!(dist(at(a), at(b)) >= 5.0 - 1e-9);
            }
        }
        let mut ports = std::collections::HashSet::new();
        let mut inputs = std::collections::HashSet::new();
        for c in d["cables"].as_array().unwrap() {
            assert!(ports.insert(format!("{}{}", c["from"], c["port"])));
            assert!(inputs.insert(c["to"].to_string()));
        }
        assert_eq!(inputs.len(), ants.len() + d["parts"].as_array().unwrap().len());
    }

    #[test]
    fn too_little_power_is_said_not_hidden() {
        let mut v = room(60.0, 20.0, 9.0);
        v["target"]["rsrpDbm"] = json!(-72.0);
        let r = run(&v);
        assert_eq!(r["status"], "power", "{r}");
        assert!(r["shortDb"].as_f64().unwrap() > 0.0);
        // and what does work: a lower minimum that gives a full design
        if let Some(e) = r["alternative"]["minEirpDbm"].as_f64() {
            v["target"]["minEirpDbm"] = json!(e);
            assert_eq!(run(&v)["status"], "ok");
        }
    }

    #[test]
    fn typed_limits_change_the_design() {
        let base = run(&room(60.0, 20.0, 30.0));
        let mut hard = room(60.0, 20.0, 30.0);
        hard["target"]["rsrpDbm"] = json!(-70.0);
        assert!(antennas(&run(&hard)).len() > antennas(&base).len());
        let mut far = room(60.0, 20.0, 30.0);
        far["target"]["minSpacingM"] = json!(40.0);
        assert!(antennas(&run(&far)).len() <= 2);
        let mut few = room(60.0, 20.0, 30.0);
        few["target"]["rsrpDbm"] = json!(-70.0);
        few["target"]["maxAntennas"] = json!(2);
        let r = run(&few);
        assert_eq!((antennas(&r).len(), r["status"].as_str()), (2, Some("coverage")));
        let mut capped = room(60.0, 20.0, 30.0);
        capped["target"]["maxEirpDbm"] = json!(9.0);
        let r = run(&capped);
        for a in antennas(&r) {
            assert!(r["maxEirpMissed"] == true || a["eirpDbm"][0].as_f64().unwrap() <= 9.0 + 1e-6);
        }
        let mut short = room(60.0, 20.0, 30.0);
        short["target"]["maxRunM"] = json!(3.0);
        assert_eq!(run(&short)["status"], "length");
    }

    #[test]
    fn antennas_the_user_placed_are_fed_where_they_are() {
        let mut v = room(60.0, 20.0, 25.0);
        v["placed"] = json!([{ "id": "A1", "x": 10.2, "z": 4.1, "model": 0 }, { "id": "A2", "x": 33.0, "z": 12.0, "model": 0 }, { "id": "A3", "x": 55.0, "z": 5.0, "model": 0 }]);
        let r = run(&v);
        assert!(r["shortDb"].is_null(), "{r}");
        let a = &antennas(&r)[0];
        assert_eq!((a["placedId"].as_str(), a["x"].as_f64()), (Some("A1"), Some(10.2)));
        assert!(antennas(&r).iter().all(|a| a["eirpDbm"][0].as_f64().unwrap() >= 5.0 - 1e-6));
    }

    #[test]
    fn the_placed_ones_are_fed_and_the_gaps_are_filled() {
        let mut v = room(60.0, 20.0, 28.0);
        v["target"]["rsrpDbm"] = json!(-75.0);
        v["placed"] = json!([{ "id": "A1", "x": 10.2, "z": 4.1, "model": 0 }]);
        v["fill"] = json!(true);
        let r = run(&v);
        assert_eq!(r["status"], "ok", "{r}");
        let a = antennas(&r);
        assert!(a.len() > 1 && a[0]["placedId"] == "A1" && a[1..].iter().all(|a| a["placedId"].is_null()));
        let at = |v: &Value| [v["x"].as_f64().unwrap(), v["z"].as_f64().unwrap()];
        assert!(a[1..].iter().all(|b| dist(at(&a[0]), at(b)) >= 5.0 - 1e-9));
    }

    /// a 360-degree cut: `back` dB behind, 3 dB at +-30 degrees
    fn beam(back: f64) -> Vec<f64> {
        (0..360).map(|a| { let p = if a > 180 { a as f64 - 360.0 } else { a as f64 }; (12.0 * (p / 60.0) * (p / 60.0)).min(back) }).collect()
    }

    #[test]
    fn a_panel_covers_what_it_faces() {
        let mut v = room(40.0, 10.0, 20.0);
        v["walls"] = json!([]);
        v["models"] = json!([{ "gainDbi": [8.0], "vertical": [vec![0.0; 181]], "horizontal": [beam(25.0)], "maxAttDb": [25.0] }]);
        v["target"]["rsrpDbm"] = json!(-62.0);
        let covered = |az: f64| {
            let mut v = v.clone();
            v["placed"] = json!([{ "id": "P", "x": 0.6, "z": 5.0, "model": 0, "azimuthDeg": az }]);
            run(&v)["design"]["coveragePct"].as_f64().unwrap()
        };
        // on the left end wall: facing along the hall, across it (both ways the same), and into the wall
        let (ahead, side, other, back) = (covered(0.0), covered(90.0), covered(270.0), covered(180.0));
        assert!(ahead > side + 5.0 && side > back, "{ahead} {side} {back}");
        assert!((side - other).abs() < 5.0, "{side} {other}");
    }

    #[test]
    fn omnis_and_panels_are_mixed_and_never_take_more_than_one_kind() {
        let mut v = room(60.0, 20.0, 28.0);
        v["target"]["rsrpDbm"] = json!(-78.0);
        v["models"] = json!([{ "gainDbi": [3.0], "vertical": [vec![0.0; 181]] }, { "gainDbi": [8.0], "vertical": [vec![0.0; 181]], "horizontal": [beam(20.0)], "maxAttDb": [20.0] }]);
        let omni = antennas(&run(&v)).len();
        let c = v["candidates"].as_array_mut().unwrap();
        for k in 0..10 {
            c.push(json!([0.3 + 6.0 * k as f64, 0.3, 1, 90.0]));
            c.push(json!([0.3 + 6.0 * k as f64, 19.7, 1, 270.0]));
        }
        let r = run(&v);
        assert_eq!(r["status"], "ok", "{r}");
        assert!(antennas(&r).len() <= omni);
        for a in antennas(&r).iter().filter(|a| a["model"] == 1) {
            let z = a["z"].as_f64().unwrap();
            assert!((a["azimuthDeg"].as_f64().unwrap() - if z < 10.0 { 90.0 } else { 270.0 }).abs() < 1e-6);
        }
    }

    #[test]
    fn a_zone_is_served_by_its_own_places() {
        let mut v = room(60.0, 20.0, 28.0);
        v["target"]["rsrpDbm"] = json!(-78.0);
        v["models"] = json!([{ "gainDbi": [3.0], "vertical": [vec![0.0; 181]] }, { "gainDbi": [8.0], "vertical": [vec![0.0; 181]], "horizontal": [beam(20.0)], "maxAttDb": [20.0] }]);
        v["walls"] = json!([]);
        // the strip z < 4 is a corridor for panels on its end walls
        let cells = v["cells"].as_array().unwrap().clone();
        v["zone"] = json!(cells.iter().map(|c| (c[1].as_f64().unwrap() < 4.0) as u8).collect::<Vec<_>>());
        let c = v["candidates"].as_array_mut().unwrap();
        c.retain(|c| c[1].as_f64().unwrap() > 4.0);
        c.push(json!([0.3, 2.0, 1, 0.0, 1]));
        c.push(json!([59.7, 2.0, 1, 180.0, 1]));
        let r = run(&v);
        assert_eq!(r["status"], "ok", "{r}");
        let kinds: Vec<u64> = antennas(&r).iter().map(|a| a["model"].as_u64().unwrap()).collect();
        assert!(kinds.contains(&0) && kinds.contains(&1), "{kinds:?}");
    }

    #[test]
    fn two_feeds_share_what_one_cannot_carry() {
        let mut v = room(60.0, 20.0, 13.0);
        v["placed"] = json!((0..10).map(|k| json!({ "id": format!("A{k}"), "x": 3.0 + 6.0 * k as f64, "z": 8.0, "model": 0 })).collect::<Vec<_>>());
        assert_eq!(run(&v)["status"], "power");
        let more: Value = json!({ "key": "f1", "x": 59.5, "z": 19.0, "powerDbm": [17.0] });
        v["feeds"][0]["powerDbm"] = json!([17.0]);
        assert_eq!(run(&v)["status"], "power");
        v["feeds"].as_array_mut().unwrap().push(more);
        let r = run(&v);
        assert!(r["shortDb"].is_null(), "{r}");
        let from: std::collections::HashSet<_> = r["design"]["cables"].as_array().unwrap().iter().map(|c| c["from"].as_str().unwrap()).filter(|f| f.starts_with('f')).collect();
        assert_eq!(from.len(), 2);
    }

    #[test]
    fn a_strong_feed_is_attenuated_to_the_maximum() {
        let mut v = room(60.0, 20.0, 40.0);
        v["target"]["maxEirpDbm"] = json!(15.0);
        v["attenuators"] = json!([{ "id": "at10", "lossDb": [10.0] }, { "id": "at20", "lossDb": [20.0] }]);
        let r = run(&v);
        assert_eq!((r["status"].as_str(), r["maxEirpMissed"].as_bool()), (Some("ok"), Some(false)), "{r}");
        assert!(antennas(&r).iter().all(|a| (5.0 - 1e-6..=15.0 + 1e-6).contains(&a["eirpDbm"][0].as_f64().unwrap())));
    }

    #[test]
    fn a_closed_cell_is_never_entered() {
        let mut v = room(60.0, 20.0, 25.0);
        // a closed band across the whole floor: the far side cannot be reached
        for z in 0..20 {
            v["grid"]["open"][z * 60 + 30] = json!(0);
        }
        v["placed"] = json!([{ "id": "A1", "x": 50.0, "z": 4.0, "model": 0 }]);
        assert_eq!(run(&v)["status"], "route");
    }

    #[test]
    fn connections_that_keep_the_minimum_come_first_nearest_first() {
        let r = rank_connections(&json!({ "minEirpDbm": 5, "options": [{ "key": "near-weak", "lengthM": 2, "eirpDbm": 1 }, { "key": "far", "lengthM": 9, "eirpDbm": 8 }, { "key": "near", "lengthM": 4, "eirpDbm": 6 }] })).unwrap();
        let keys: Vec<_> = r["options"].as_array().unwrap().iter().map(|o| o["key"].as_str().unwrap()).collect();
        assert_eq!(keys, ["near", "far", "near-weak"]);
    }
}
