"""The plan takes the lengths printed on the drawing, the picture follows, impossible sizes are reported."""
import cv2
import numpy as np
import pytest

from floorplan import true_size
from floorplan.room_names import name_rooms
from floorplan.rooms import Room
from floorplan.walls import Wall

PPM = 20.0


def test_solve_gives_every_size_and_keeps_the_rest():
    cuts, d = true_size._solve([(0, 300, 20.0), (400, 800, 21.0)], PPM)
    assert cuts == [0, 300, 400, 800]
    assert d == pytest.approx([20, 5, 21])


def test_a_part_without_a_size_takes_what_is_left():
    # right side 16 + 36, left side 30 from the bottom: 6 m are left for the part between, drawn as 17
    cuts, d = true_size._solve([(0, 228, 16.0), (228, 960, 36.0), (560, 960, 30.0)], PPM)
    assert cuts == [0, 228, 560, 960] and d == pytest.approx([16, 6, 30])


def test_solve_refuses_what_cannot_be_true():
    # 16 and 30 do not go into 36 with nothing less than half a metre between
    assert true_size._solve([(0, 240, 16.0), (0, 720, 36.0)], PPM) is not None
    assert true_size._solve([(0, 240, 16.0), (0, 720, 36.0), (300, 720, 30.0)], PPM) is None


def _drawing():
    """A 40 x 24 m plan whose left part is printed 20 M but drawn 14 m wide."""
    img = np.full((760, 1000, 3), 255, np.uint8)
    walls = [Wall((100, 200), (900, 200), 4), Wall((100, 680), (900, 680), 4)]
    walls += [Wall((x, 200), (x, 680), 4, orientation="v") for x in (100, 380, 900)]
    for w in walls:
        cv2.line(img, tuple(map(int, w.a)), tuple(map(int, w.b)), (0, 0, 0), 4)
    texts = []

    def size(a, b, text):
        cv2.arrowedLine(img, a, b, (60, 60, 230), 1, tipLength=0.02)
        cv2.arrowedLine(img, b, a, (60, 60, 230), 1, tipLength=0.02)
        mx, my = (a[0] + b[0]) // 2, (a[1] + b[1]) // 2
        cv2.rectangle(img, (mx - 26, my - 9), (mx + 26, my + 9), (255, 255, 255), -1)
        cv2.putText(img, text, (mx - 24, my + 7), 0, 0.6, (0, 0, 0), 2)
        texts.append({"text": text, "kind": "dimension", "score": 0.99, "x": mx, "y": my, "height": 18,
                      "box": [[mx - 25, my - 9], [mx + 25, my - 9], [mx + 25, my + 9], [mx - 25, my + 9]]})

    size((102, 120), (378, 120), "20 M")
    size((382, 120), (898, 120), "26 M")
    size((940, 202), (940, 678), "24 M")
    return img, texts, walls


def test_walls_and_picture_take_the_printed_length():
    img, texts, walls = _drawing()
    fit = true_size.plan(img, texts, walls, PPM)
    assert fit["changed"] and {s["text"]: s["state"] for s in fit["sizes"]} == {"26 M": "used", "24 M": "used", "20 M": "used"}
    to = true_size.Stretch(fit, 1000, 760)
    a, b, c = (to.point((x, 200))[0] for x in (100, 380, 900))
    assert (b - a) / PPM == pytest.approx(20, abs=0.05) and (c - b) / PPM == pytest.approx(26, abs=0.05)
    out = to.picture(img)
    assert (out.shape[1], out.shape[0]) == to.size
    for x in (a, b, c):                  # the drawn wall lies where the wall is
        assert out[400, int(round(x))].max() < 60


def test_the_users_other_scale_wins():
    img, texts, walls = _drawing()
    assert true_size.plan(img, texts, walls, PPM * 1.3) is None


def _text(t, x, y, w=80, h=16):
    return {"text": t, "kind": "label", "x": x, "y": y, "height": h,
            "box": [[x - w / 2, y - h / 2], [x + w / 2, y - h / 2], [x + w / 2, y + h / 2], [x - w / 2, y + h / 2]]}


def test_room_names_join_lines_and_leave_inner_rooms_alone():
    hall = Room([(0, 0), (600, 0), (600, 400), (0, 400)], 1, 0.9)
    lift = Room([(10, 10), (110, 10), (110, 90), (10, 90)], 1, 0.9)
    many = Room([(700, 0), (900, 0), (900, 400), (700, 400)], 1, 0.9)
    texts = [_text("Bal-Bharati Office", 300, 200, 150), _text("(Mini Theater Building)", 300, 222, 180), _text("Lift", 60, 50, 30)]
    texts += [_text(f"note {i}", 800, 40 + 80 * i) for i in range(4)]
    yard = Room([(0, 500), (300, 500), (300, 700), (0, 700)], 1, 0.9)
    texts.append(_text("FFL +346.60", 100, 600))
    name_rooms([hall, lift, many, yard], texts)
    assert yard.label is None
    assert hall.label == "Bal-Bharati Office (Mini Theater Building)" and lift.label == "Lift" and many.label is None
