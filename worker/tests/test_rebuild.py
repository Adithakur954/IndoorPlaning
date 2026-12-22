"""Rooms from one continuous band of wall, door and glass (floorplan/rebuild.py; a test, not used by the import)."""
import cv2
import numpy as np

from floorplan.rebuild import rebuild

PPM = 20.0


def _plan():
    """Two rooms with walls of different thickness, a door between them, a glass side, and a line outside."""
    m = np.zeros((400, 700), np.uint8)
    m[60:300, 60:500] = 4
    m[50:62, 50:510] = m[290:302, 50:510] = m[50:302, 50:62] = 1      # 0.6 m outside walls
    m[50:302, 498:510] = 1
    m[62:290, 278:282] = 1                                            # 0.2 m partition
    m[150:170, 278:282] = 2                                           # 1 m door in it
    m[110:240, 498:510] = 3                                           # glass side
    m[100:103, 560:680] = 1                                           # a line outside the building
    return m


def test_rooms_close_over_doors_and_glass_and_outside_line_is_flagged():
    r = rebuild(_plan(), PPM)
    assert len([q for q in r["rooms"] if not q["flags"]]) == 2
    doors = [o for o in r["openings"] if o["kind"] == "door" and not o["flags"]]
    assert len(doors) == 1 and abs(doors[0]["widthM"] - 1.0) < 0.3
    assert any(o["kind"] == "window" and not o["flags"] for o in r["openings"])
    assert [w for w in r["walls"] if w["flags"]], "kept, but flagged"
    th = [w["thicknessPx"] for w in r["walls"] if not w["flags"]]
    assert min(th) < 7 and max(th) > 9                                # each wall its own thickness


def test_wall_shorter_than_the_smoothing_does_not_fail():
    m = np.zeros((300, 300), np.uint8)
    m[50:53, 50:250] = m[247:250, 50:250] = m[50:250, 50:53] = m[50:250, 247:250] = 1
    m[40:53, 150:153] = 2
    rebuild(m, 60.0)


def test_gap_in_the_outside_wall_is_joined_but_an_opening_inside_is_not():
    m = _plan()
    m[290:302, 340:380] = 0                                           # 2 m missing from the outside wall
    m[200:240, 278:282] = 4                                           # 2 m wide open passage in the partition
    r = rebuild(m, PPM)
    joined = [j for w in r["walls"] for j in w["joined"]]
    assert len(joined) == 1 and all(p[1] > 280 for p in joined[0])
    assert sum(q["areaM2"] for q in r["rooms"] if not q["flags"]) > 200


def _hall(beam_ink, bays):
    """A hall with a 5 x 4 grid of columns; the first `bays` grid lines are labelled as wall."""
    m = np.full((620, 780), 0, np.uint8)
    m[40:580, 40:740] = 4
    g = np.full(m.shape, 255, np.uint8)
    for s in (np.s_[34:46, 34:746], np.s_[574:586, 34:746], np.s_[34:586, 34:46], np.s_[34:586, 734:746]):
        m[s], g[s] = 1, 30
    xs, ys = (140, 260, 380, 500, 620), (130, 250, 370, 490)
    lines = [np.s_[y - 2:y + 3, a + 10:b - 10] for y in ys for a, b in zip(xs, xs[1:])]
    lines += [np.s_[a + 10:b - 10, x - 2:x + 3] for x in xs for a, b in zip(ys, ys[1:])]
    for s in lines[:bays]:
        m[s], g[s] = 1, beam_ink
    for x in xs:
        for y in ys:
            m[y - 10:y + 11, x - 10:x + 11], g[y - 10:y + 11, x - 10:x + 11] = 5, 30
    return m, g


def test_faint_beam_grid_is_no_wall_but_dark_lines_or_a_few_faint_ones_are():
    m, g = _hall(200, 99)
    assert len(rebuild(m, PPM, gray=g)["beams"]) > 10
    assert not rebuild(m, PPM)["beams"]                               # without the drawing nothing is taken out
    m, g = _hall(30, 99)
    assert not rebuild(m, PPM, gray=g)["beams"]                       # as dark as the walls: walls
    m, g = _hall(200, 6)
    assert not rebuild(m, PPM, gray=g)["beams"]                       # a few light partitions on the grid stay


def test_planting_at_the_edge_is_flagged_and_a_shaft_inside_is_not():
    m = _plan()
    m[302:360, 50:510] = 15
    m[348:360, 50:510] = m[290:360, 50:62] = m[290:360, 498:510] = 1  # a planted strip along the building
    r = rebuild(m, PPM)
    assert [q for q in r["rooms"] if any("outer edge" in f for f in q["flags"])]
    assert len([q for q in r["rooms"] if not q["flags"]]) == 2


def _sketch(seen_bottom=False, furniture=False):
    """Two halls drawn with plain lines, 20 px/m; the model misses most of the long bottom wall."""
    gray = np.full((700, 1300), 255, np.uint8)
    for a, b in (((100, 100), (1100, 100)), ((100, 600), (1100, 600)), ((100, 100), (100, 600)), ((1100, 100), (1100, 600)), ((600, 100), (600, 600))):
        cv2.line(gray, a, b, 0, 4)
    labels = np.where(cv2.dilate((gray < 100).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0, 1, 0).astype(np.uint8)
    labels[(labels == 0) & (cv2.rectangle(np.zeros_like(gray), (100, 100), (1100, 600), 1, -1) > 0)] = 4
    if not seen_bottom:
        labels[590:612, 250:560] = 0
        labels[590:612, 700:1090] = 0
    if furniture:
        cv2.line(gray, (100, 350), (600, 350), 0, 4)
    return labels, gray


def test_a_wall_the_model_saw_only_in_part_is_completed_along_its_drawn_line():
    from floorplan.rebuild import rebuild
    labels, gray = _sketch()
    r = rebuild(labels, 20.0, gray=gray)
    rooms = [q for q in r["rooms"] if not q["flags"]]
    assert r["sketch"] and len(rooms) == 2 and all(abs(q["areaM2"] - 625) < 15 for q in rooms)
    assert not any(w["flags"] for w in r["walls"])


def test_lines_are_not_followed_when_the_walls_already_close():
    from floorplan.rebuild import rebuild
    labels, gray = _sketch(seen_bottom=True, furniture=True)
    r = rebuild(labels, 20.0, gray=gray)
    assert not r["sketch"] and len(r["rooms"]) == 2


def test_a_space_marked_open_to_sky_is_no_room_on_a_sketch():
    from floorplan.rebuild import rebuild
    labels, gray = _sketch()
    r = rebuild(labels, 20.0, gray=gray, names=[(850, 350, "Open To SKY"), (350, 350, "Hall")])
    assert [bool(q["flags"]) for q in sorted(r["rooms"], key=lambda q: q["polygon"][0][0])].count(True) == 1


def test_the_border_round_the_sheet_is_not_a_wall():
    from floorplan.rebuild import rebuild
    labels, gray = _sketch()
    big_l, big_g = np.zeros((900, 1500), np.uint8), np.full((900, 1500), 255, np.uint8)
    big_l[100:800, 100:1400], big_g[100:800, 100:1400] = labels, gray
    cv2.rectangle(big_g, (20, 20), (1480, 880), 0, 3)
    big_l[18:23, 20:1480] = 1                                # the model took most of the border for a wall
    big_l[20:880, 1478:1483] = 1
    r = rebuild(big_l, 20.0, gray=big_g)
    assert r["sketch"] and max(q["areaM2"] for q in r["rooms"] if not q["flags"]) < 700


def test_join_drawn_closes_a_gap_only_along_a_drawn_line():
    from floorplan.rebuild import Graph, join_drawn

    def plan(line):
        gray = np.full((420, 420), 255, np.uint8)
        if line == "solid":
            gray[250:401, 199:202] = 40
        elif line == "dotted":
            for y in range(250, 401, 12):
                gray[y:y + 5, 199:202] = 40
        g = Graph()
        a, b, c, d = (g.node(x, 400) for x in (20, 190, 210, 400))
        top, loose = g.node(200, 20), g.node(200, 250)
        g.edges += [[a, b, 2.0], [b, c, 2.0], [c, d, 2.0], [top, loose, 2.0]]
        join_drawn(g, gray, 25.0)
        return len(g.edges)

    assert plan("solid") > 4 and plan("dotted") == 4 and plan("none") == 4


def test_a_page_border_beside_a_size_does_not_hide_its_arrow():
    from floorplan import printed_sizes

    img = np.full((1000, 400, 3), 255, np.uint8)
    img[10:990, 40:43] = 0                                    # the border runs through the text box
    img[400:900, 90:94] = (0, 0, 255)
    img[402:408, 82:102] = img[892:898, 82:102] = (0, 0, 255)
    img[625:675, 30:150] = (0, 255, 255)
    size = {"text": "30 M", "metres": 30.0, "box": np.array([[32, 627], [148, 627], [148, 673], [32, 673]], float)}
    found = [q["length"] for q in printed_sizes.lines_of(img, size) if not q["horizontal"]]
    assert any(abs(v - 499) < 10 for v in found)
