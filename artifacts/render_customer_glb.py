"""Render floorwise isometric previews directly from a GLB's real triangles."""
import json
import math
import struct
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).parent / "ravinder-package"
GLB_PATH = ROOT / "05_3D_Model" / "Building_Model.glb"
OUT = Path(__file__).parent / "ravinder-floor-views"
W, H = 1800, 1020


def read_glb(path):
    data = path.read_bytes()
    jlen = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20 + jlen].decode("utf-8"))
    bin_start = 20 + jlen + 8
    return doc, data[bin_start:]


def matmul(a, b):
    return [sum(a[k * 4 + r] * b[c * 4 + k] for k in range(4)) for c in range(4) for r in range(4)]


def local_matrix(node):
    if "matrix" in node:
        return node["matrix"]
    t = node.get("translation", [0, 0, 0]); s = node.get("scale", [1, 1, 1]); q = node.get("rotation", [0, 0, 0, 1])
    x, y, z, w = q
    return [
        (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
        2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
        2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
        *t, 1,
    ]


def transform(m, p):
    x, y, z = p
    return (m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14])


def accessor_values(doc, binary, index):
    acc = doc["accessors"][index]; view = doc["bufferViews"][acc["bufferView"]]
    offsets = {5126: ("f", 4), 5123: ("H", 2), 5125: ("I", 4)}
    fmt, unit = offsets[acc["componentType"]]
    ncomp = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[acc["type"]]
    stride = view.get("byteStride", unit * ncomp); start = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    return [struct.unpack_from("<" + fmt * ncomp, binary, start + i * stride) for i in range(acc["count"])]


def color_for(doc, primitive, extras):
    if extras.get("kind") == "equipment":
        colors = {"antenna": "#263a68", "panel-antenna": "#1d4ed8", "splitter": "#137363", "coupler": "#225192", "combiner": "#643b96", "riser": "#3c5559", "source": "#a0492d"}
        if extras.get("deviceType") in colors: return colors[extras["deviceType"]]
    if extras.get("kind") == "cable": return extras.get("feedColor") or "#0e7490"
    material = doc.get("materials", [])[primitive.get("material", -1)] if 0 <= primitive.get("material", -1) < len(doc.get("materials", [])) else {}
    factor = material.get("pbrMetallicRoughness", {}).get("baseColorFactor", [0.77, 0.82, 0.8, 1])
    return "#%02x%02x%02x" % tuple(round(max(0, min(1, c)) * 255) for c in factor[:3])


def shade(hex_color, points):
    rgb = tuple(int(hex_color[i:i + 2], 16) for i in (1, 3, 5))
    a, b, c = points
    u = tuple(b[i] - a[i] for i in range(3)); v = tuple(c[i] - a[i] for i in range(3))
    n = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
    mag = math.sqrt(sum(x * x for x in n)) or 1
    light = max(0, sum((n[i] / mag) * x for i, x in enumerate((0.45, 0.78, 0.43))))
    scale = 0.54 + 0.46 * light
    return tuple(round(x * scale) for x in rgb)


def font(size, bold=False):
    candidate = Path("C:/Windows/Fonts/segoeuib.ttf" if bold else "C:/Windows/Fonts/segoeui.ttf")
    return ImageFont.truetype(str(candidate), size) if candidate.exists() else ImageFont.load_default()


def main():
    doc, binary = read_glb(GLB_PATH); nodes = doc["nodes"]
    floors = [i for i, n in enumerate(nodes) if n.get("extras", {}).get("kind") == "floor"]
    OUT.mkdir(parents=True, exist_ok=True)
    for floor_index in floors:
        floor = nodes[floor_index]; triangles = []; lines = []; equipment = []

        def walk(index, parent):
            node = nodes[index]; transform_world = matmul(parent, local_matrix(node)); extras = node.get("extras", {})
            if node.get("mesh") is not None:
                for primitive in doc["meshes"][node["mesh"]]["primitives"]:
                    pos = accessor_values(doc, binary, primitive["attributes"]["POSITION"])
                    pts = [transform(transform_world, p) for p in pos]
                    mode = primitive.get("mode", 4); color = color_for(doc, primitive, extras)
                    indices = accessor_values(doc, binary, primitive["indices"]) if primitive.get("indices") is not None else [(i,) for i in range(len(pts))]
                    ids = [x[0] for x in indices]
                    if mode == 4:
                        for k in range(0, len(ids) - 2, 3):
                            tri = [pts[ids[k]], pts[ids[k + 1]], pts[ids[k + 2]]]
                            depth = sum(p[0] + p[2] - p[1] for p in tri) / 3
                            triangles.append((depth, tri, shade(color, tri)))
                    elif mode in (1, 2, 3):
                        step = 2 if mode in (1, 3) else len(ids)
                        for k in range(0, len(ids) - 1, step): lines.append((color, [pts[ids[k]], pts[ids[k + 1]]]))
                    if extras.get("kind") == "equipment":
                        equipment.append((transform(transform_world, (0, 0, 0)), extras))
            for child in node.get("children", []): walk(child, transform_world)

        walk(floor_index, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
        if not triangles: continue
        project = lambda p: ((p[0] - p[2]) * 0.7071, (p[0] + p[2]) * 0.4082 - p[1] * 0.8165)
        points = [project(p) for _, tri, _ in triangles for p in tri]
        minx, maxx = min(p[0] for p in points), max(p[0] for p in points); miny, maxy = min(p[1] for p in points), max(p[1] for p in points)
        scale = min((W - 150) / max(1, maxx - minx), (H - 180) / max(1, maxy - miny))
        origin_x = (W - (maxx - minx) * scale) / 2; origin_y = 82 + (H - 150 - (maxy - miny) * scale) / 2
        xy = lambda p: (round(origin_x + (p[0] - minx) * scale), round(origin_y + (p[1] - miny) * scale))
        image = Image.new("RGB", (W, H), "#f5f8f7"); draw = ImageDraw.Draw(image)
        draw.text((28, 20), floor.get("name", floor["extras"].get("name", "Floor")), fill="#193c39", font=font(26, True))
        draw.text((28, 53), "Isometric view from Building_Model.glb | saved architectural and RF geometry", fill="#637873", font=font(14))
        for _, tri, color in sorted(triangles, key=lambda item: item[0]): draw.polygon([xy(project(p)) for p in tri], fill=color)
        for color, segment in lines:
            draw.line([xy(project(p)) for p in segment], fill=color, width=2)
        # Hide nearby labels with a stable, floor-local overlap rule.
        boxes = []; labels = []
        for pos, e in sorted(equipment, key=lambda item: (item[1].get("deviceType") not in ("source", "combiner", "splitter", "coupler"), item[1].get("name", ""))):
            x, y = xy(project(pos)); label = f"{e.get('name', 'RF device')} | {e.get('displayName', e.get('type', 'RF equipment'))}"
            bb = draw.textbbox((0, 0), label, font=font(12)); width = bb[2] + 10; rect = (x + 5, y - 18, x + 5 + width, y + 2)
            if any(rect[0] < b[2] + 4 and rect[2] + 4 > b[0] and rect[1] < b[3] + 3 and rect[3] + 3 > b[1] for b in boxes): continue
            boxes.append(rect); labels.append((x, y, label))
        for x, y, label in labels:
            bb = draw.textbbox((0, 0), label, font=font(12)); width = bb[2] + 10
            draw.rounded_rectangle((x + 4, y - 19, x + 4 + width, y + 3), radius=3, fill="#ffffff", outline="#8fa19c")
            draw.text((x + 9, y - 17), label, fill="#183e3a", font=font(12))
        counts = {}
        for _, e in equipment: counts[e.get("deviceType", "other")] = counts.get(e.get("deviceType", "other"), 0) + 1
        legend = "  |  ".join(f"{name}: {count}" for name, count in sorted(counts.items()))
        draw.rectangle((0, H - 36, W, H), fill="#ffffff"); draw.text((24, H - 27), legend, fill="#35504a", font=font(12))
        image.save(OUT / f"{floor.get('name','floor').replace(' ','_')}.png")
        print(floor.get("name", floor["extras"].get("name", "Floor")), len(triangles), len(equipment), len(lines), "triangles")


if __name__ == "__main__": main()
