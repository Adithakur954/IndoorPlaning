"""Exports a trained checkpoint to ONNX (dynamic height/width, multiples of 32) and checks it against PyTorch.

    train/.venv/Scripts/python.exe train/export_onnx.py --ckpt train/runs/run4/best.pt --out worker/models/floorplan_unet_v1.onnx
"""
import argparse
import os
import sys

import numpy as np
import torch

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import evaluate as E  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--aux", action="store_true",
                    help="also export the extra heads as a 2nd output 'aux' (sigmoid): wall centre-line, boundary "
                         "(run 7 preset E). Without it only the class scores are exported, as before")
    args = ap.parse_args()
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model, ck = E.load_model(args.ckpt, device)
    model = model.float().eval()
    names = ["logits"]
    if args.aux:
        if not (ck.get("centreline") and ck.get("boundary_head")) or ck.get("junction_head"):
            raise SystemExit("--aux needs a checkpoint with a centre-line channel and a boundary head (preset E)")

        class WithAux(torch.nn.Module):
            def __init__(self, inner, n):
                super().__init__()
                self.inner, self.n = inner, n

            def forward(self, x):
                out = self.inner(x)
                return out[:, :self.n], torch.sigmoid(out[:, self.n:self.n + 2])   # [centre-line, boundary]

        model = WithAux(model.model, ck["n_classes"]).to(device).float().eval()
        names = ["logits", "aux"]
    dummy = torch.randn(1, 3, 512, 640, device=device)
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    torch.onnx.export(model, dummy, args.out, input_names=["image"], output_names=names,
                      dynamic_axes={"image": {2: "h", 3: "w"}, **{k: {2: "h", 3: "w"} for k in names}},
                      opset_version=17, dynamo=False)
    print("exported", args.out, f"{os.path.getsize(args.out) / 1e6:.1f} MB", "step", ck["step"], "score", ck["score"])

    import onnxruntime as ort
    sess = ort.InferenceSession(args.out, providers=["CPUExecutionProvider"])
    worst = 0.0
    for h, w in ((512, 640), (384, 768), (1024, 1024)):
        x = torch.randn(1, 3, h, w)
        with torch.no_grad():
            ref = model(x.to(device))
            ref = (ref[0] if isinstance(ref, tuple) else ref).cpu().numpy()
        got = sess.run(None, {"image": x.numpy()})[0]
        agree = float((ref.argmax(1) == got.argmax(1)).mean())
        worst = max(worst, float(np.abs(ref - got).max()))
        print(f"  {h}x{w}: label agreement PyTorch vs ONNX {agree * 100:.3f}%  max |logit diff| {np.abs(ref - got).max():.4f}")


if __name__ == "__main__":
    main()
