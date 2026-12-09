"""python -m floorplan job.json                       reconstruct (image, out_dir, scale, options)
python -m floorplan preview <input> <out.png> [--page N] [--rotate R] [--max-side S]
                                                    normalised PNG of an image or one PDF page (N from 0)
python -m floorplan thumbs <input> <out_dir> [--max-side S] [--limit L]
                                                    thumb-<n>.png of every page and each page's size
python -m floorplan device detect|gpu|cpu|show [--file F]
                                                    choose the model's device once (GPU when a real run works on
                                                    it, else CPU) and save it; gpu / cpu save that choice; show reads it"""
import json
import sys
import os
import contextlib

from .pipeline import reconstruct


def preview(src: str, dst: str, max_side: int = 1800, page: int = 0, rotate: int = 0) -> int:
    """A normalised PNG of the input (also for PDF pages) for scale calibration."""
    import cv2

    from .preprocess import load_image, normalise_size

    image, pages = load_image(src, page=page, rotate=rotate)
    original = (image.shape[1], image.shape[0])
    small, factor = normalise_size(image, max_side)
    cv2.imwrite(dst, small)
    print(json.dumps({"status": "done", "width": small.shape[1], "height": small.shape[0],
                      "originalWidth": original[0], "originalHeight": original[1],
                      "previewScale": factor, "pages": pages, "page": page, "rotate": rotate}))
    return 0


def thumbs(src: str, out_dir: str, max_side: int = 220, limit: int = 200) -> int:
    from .preprocess import page_count, page_thumbnails

    pages = page_thumbnails(src, out_dir, max_side=max_side, limit=limit)
    print(json.dumps({"status": "done", "pages": page_count(src), "thumbnails": pages}))
    return 0


def _flags(args: list[str]) -> dict:
    """--name value pairs as integers."""
    out = {}
    for i in range(0, len(args) - 1, 2):
        if not args[i].startswith("--"):
            raise ValueError(f"unexpected argument {args[i]!r}")
        out[args[i][2:].replace("-", "_")] = int(args[i + 1])
    if len(args) % 2:
        raise ValueError(f"{args[-1]!r} has no value")
    return out


def device(args: list[str]) -> int:
    from pathlib import Path

    from . import model

    action = args[0] if args else "show"
    out = Path(args[args.index("--file") + 1]) if "--file" in args else None
    if action == "show":
        if out:
            model.DEVICE_FILE = out
        print(json.dumps({"status": "done", **model.saved_device()}))
        return 0
    if action not in ("detect", "gpu", "cpu"):
        raise ValueError(f"unknown device action {action!r}")
    if not model.available():
        raise RuntimeError("the floor-plan model or onnxruntime is missing")
    record = model.detect(out, force=None if action == "detect" else action)
    print(json.dumps({"status": "done", **record}))
    return 0 if action != "gpu" or record["device"] == "gpu" else 1


def main() -> int:
    if len(sys.argv)>=2 and sys.argv[1]=="serve":
        # Stdout is reserved for JSON responses; library output goes to stderr.
        requests=0
        for line in sys.stdin:
            try:
                request=json.loads(line)
                with contextlib.redirect_stdout(sys.stderr):
                    job=json.loads(open(request["job"],encoding="utf-8").read())
                    result=reconstruct(job["image"],job["out_dir"],scale=job.get("scale"),options=job.get("options"))
                    result["metrics"].update(workerPid=os.getpid(),workerRequest=requests+1)
                    from pathlib import Path
                    (Path(job["out_dir"])/"result.json").write_text(json.dumps(result,indent=2),encoding="utf-8")
                response={"status":"done","walls":len(result["walls"]),"rooms":len(result["rooms"]),"openings":len(result["openings"])}
            except Exception as error:
                response={"status":"failed","error":str(error)}
            requests+=1
            print(json.dumps({**response,"workerPid":os.getpid(),"workerRequest":requests}),flush=True)
        return 0
    if len(sys.argv) >= 2 and sys.argv[1] == "device":
        try:
            return device(sys.argv[2:])
        except Exception as error:  # reported to the caller
            print(json.dumps({"status": "failed", "error": str(error)}))
            return 1
    if len(sys.argv) >= 4 and sys.argv[1] in ("preview", "thumbs"):
        try:
            flags = _flags(sys.argv[4:])
            command = preview if sys.argv[1] == "preview" else thumbs
            return command(sys.argv[2], sys.argv[3], **flags)
        except Exception as error:  # reported to the caller
            print(json.dumps({"status": "failed", "error": str(error)}))
            return 1
    if len(sys.argv) < 2:
        print("usage: python -m floorplan job.json | preview <input> <out.png> [--page N] | "
              "thumbs <input> <out_dir>", file=sys.stderr)
        return 2
    job = json.loads(open(sys.argv[1], encoding="utf-8").read())
    try:
        result = reconstruct(job["image"], job["out_dir"], scale=job.get("scale"),
                             options=job.get("options"))
    except Exception as error:  # reported to the caller as a failed job
        print(json.dumps({"status": "failed", "error": str(error)}))
        return 1
    print(json.dumps({"status": "done", "walls": len(result["walls"]),
                      "rooms": len(result["rooms"]), "openings": len(result["openings"])}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
