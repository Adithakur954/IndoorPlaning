"""The scale from all printed sizes together: the ones that agree set it, the others are reported."""
import cv2
import numpy as np

from floorplan import printed_sizes as ps


def sheet(*arrows):
    """White sheet with red arrows broken by their text; arrows = (x0, y0, x1, y1, text). Returns picture, texts."""
    img, texts = np.full((900, 1500, 3), 255, np.uint8), []
    for x0, y0, x1, y1, text in arrows:
        for a, b in (((x0, y0), (x1, y1)), ((x1, y1), (x0, y0))):
            cv2.arrowedLine(img, a, b, (0, 0, 230), 2, tipLength=12 / max(abs(x1 - x0), abs(y1 - y0)))
        cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
        cv2.rectangle(img, (cx - 32, cy - 11), (cx + 32, cy + 11), (0, 255, 255), -1)
        texts.append({"text": text, "box": [[cx - 32, cy - 11], [cx + 32, cy - 11], [cx + 32, cy + 11], [cx - 32, cy + 11]]})
    return img, texts


def test_two_arrows_in_one_row_are_two_lengths_and_a_wrong_size_is_reported():
    img, texts = sheet((100, 60, 400, 60, "30 M"), (420, 60, 940, 60, "-52 M"), (1100, 100, 1100, 460, "36 M"), (1100, 480, 1100, 780, "16 M"))
    r = ps.estimate(img, texts)
    assert abs(r["pxPerM"] - 10) < 0.2
    assert r["odd"] == ["16 M"]
    assert {f["text"]: f["agrees"] for f in r["found"]} == {"30 M": True, "52 M": True, "36 M": True, "16 M": False}


def test_two_sizes_that_disagree_give_a_doubtful_scale():
    img, texts = sheet((100, 60, 700, 60, "52 M"), (1100, 100, 1100, 460, "54 M"))
    r = ps.estimate(img, texts)
    assert r["confidence"] < 0.7 and len(r["odd"]) == 1


def test_nothing_printed_gives_no_scale():
    img, _ = sheet()
    assert ps.estimate(img, [{"text": "Hall-1", "box": [[10, 10], [60, 10], [60, 30], [10, 30]]}])["pxPerM"] is None


def test_a_row_of_bays_is_reported_as_what_the_scale_came_from():
    texts = [{"text": "5,800", "kind": "dimension", "how": "mm", "metres": 5.8, "x": 100 + 116 * i, "y": 50.0,
              "box": [[80 + 116 * i, 44], [120 + 116 * i, 44], [120 + 116 * i, 56], [80 + 116 * i, 56]]} for i in range(8)]
    from floorplan import printed_scale
    texts = [{**t, "how": next(iter(printed_scale.CHAIN_UNITS))} for t in texts]
    r = ps.estimate(np.full((400, 1200, 3), 255, np.uint8), texts)
    assert abs(r["pxPerM"] - 20) < 0.1
    row = r["found"][0]
    assert row["text"].startswith("8 sizes in a row") and abs(row["metres"] - 7 * 5.8) < 0.01 and row["horizontal"]
