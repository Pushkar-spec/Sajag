"""Export checklist (docs/MODELS_AND_TRAINING.md §4) in one command.

    python -m export.package --kind eye   --run out/eye_state      --dest out/models
    python -m export.package --kind yawn  --run out/yawn           --dest out/models
    python -m export.package --kind drive --run out/driving_events --dest out/models

For each model:
1. Convert to a TF.js graph model with uint8 weights.
2. Run the *converted* model in Node (``run_tfjs.mjs``) on held-out inputs and compare with the
   float Keras model. If quantised accuracy (or macro-F1) moves by more than 1 point either way,
   fewer than 98 % of decisions agree, or any output moves by more than 0.15, re-export as
   float16 and check again.
3. Check the model folder is ≤ 5 MB.
4. Write ``golden.json`` (10 fixed inputs with expected outputs) for the app's vitest, and update
   ``manifest.json`` (name, version, input shape, threshold, classes, dataset, metrics).

Needs Node 18+ and ``npm install --prefix ml/export`` once (installs @tensorflow/tfjs).
"""

from __future__ import annotations

import argparse
import json
import subprocess
import tempfile
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
MAX_BYTES = 5 * 1024 * 1024

KINDS = {
    "eye": {"name": "eye_state", "keras": "eye_state.keras", "output": "p_closed"},
    "yawn": {"name": "yawn", "keras": "yawn.keras", "output": "p_yawn"},
    "drive": {"name": "driving_events", "keras": "driving_events.keras", "output": "class_probs"},
}


def load_eval(kind: str, run: Path, limit: int) -> tuple[np.ndarray, np.ndarray]:
    if kind == "drive":
        d = np.load(run / "eval_windows.npz")
        x, y = d["x"], d["y"]
        if len(x) > limit:  # keep every event window, subsample normal ones
            rng = np.random.default_rng(0)
            ev = np.flatnonzero(y != 0)
            nm = rng.choice(np.flatnonzero(y == 0), max(0, limit - len(ev)), replace=False)
            idx = np.sort(np.concatenate([ev, nm]))
            x, y = x[idx], y[idx]
        return x.astype(np.float32), y
    from eye_yawn.train import TASKS, make_ds

    rows = json.loads((run / "eval_sample.json").read_text())[:limit]
    size = TASKS[kind]["size"]
    xs = np.concatenate([b[0].numpy() for b in make_ds(rows, size, 256, False)])
    return xs.astype(np.float32), np.array([r["label"] for r in rows])


def run_tfjs(model_dir: Path, x: np.ndarray) -> np.ndarray:
    if not (HERE / "node_modules" / "@tensorflow" / "tfjs").exists():
        subprocess.run(["npm", "install", "--silent", "--prefix", str(HERE)], check=True)
    with tempfile.TemporaryDirectory() as tmp:
        xin, yout = Path(tmp) / "x.f32", Path(tmp) / "y.f32"
        x.astype(np.float32).tofile(xin)
        subprocess.run(
            [
                "node",
                str(HERE / "run_tfjs.mjs"),
                str(Path(model_dir).resolve()),
                str(xin),
                json.dumps(list(x.shape)),
                str(yout),
            ],
            check=True,
            cwd=HERE,
        )
        y = np.fromfile(yout, dtype=np.float32)
    return y.reshape(len(x), -1)


def score(kind: str, y: np.ndarray, p: np.ndarray, threshold: float) -> float:
    if kind == "drive":
        from sklearn.metrics import f1_score

        return float(
            f1_score(y, p.argmax(1), labels=sorted(set(y.tolist())), average="macro", zero_division=0)
        )
    return float(np.mean((p[:, 0] >= threshold) == (y == 1)))


def agreement(kind: str, a: np.ndarray, b: np.ndarray, threshold: float) -> float:
    if kind == "drive":
        return float(np.mean(a.argmax(1) == b.argmax(1)))
    return float(np.mean((a[:, 0] >= threshold) == (b[:, 0] >= threshold)))


def package(kind: str, run: Path, dest: Path, version: str, limit: int, dataset: str) -> dict:
    import keras

    from .tfjs import convert, folder_size

    cfg = KINDS[kind]
    report = json.loads((run / "report.json").read_text())
    threshold = float(report.get("threshold", 0.5))
    x, y = load_eval(kind, run, limit)
    model = keras.models.load_model(run / cfg["keras"], compile=False)
    p_float = model.predict(x, verbose=0).reshape(len(x), -1)
    s_float = score(kind, y, p_float, threshold)

    out_dir = dest / cfg["name"]
    checks = {}
    for quant in ("uint8", "float16"):
        convert(run / cfg["keras"], out_dir, quant)
        p_js = run_tfjs(out_dir, x)
        s_js = score(kind, y, p_js, threshold)
        checks = {
            "quantization": quant,
            "metric": "macro_f1" if kind == "drive" else "accuracy",
            "float_keras": round(s_float, 4),
            "tfjs": round(s_js, 4),
            "drop_points": round(100 * (s_float - s_js), 2),
            "max_abs_output_diff": float(np.abs(p_js - p_float).max()),
            "decision_agreement": round(agreement(kind, p_float, p_js, threshold), 4),
            "eval_inputs": int(len(x)),
            "size_bytes": folder_size(out_dir),
        }
        print(json.dumps(checks))
        # A lucky gain is still a broken model: require a small *absolute* change and the same
        # decisions on (almost) every input.
        checks["quantization_ok"] = (
            abs(checks["drop_points"]) <= 1.0
            and checks["decision_agreement"] >= 0.98
            and checks["max_abs_output_diff"] <= 0.15  # personal thresholds need faithful scores
        )
        if checks["quantization_ok"]:
            break
        print(f"{quant} lost {checks['drop_points']} points; trying the next option")
    checks["size_ok"] = checks["size_bytes"] <= MAX_BYTES

    pick = np.linspace(0, len(x) - 1, 10).astype(int)
    gx = x[pick].copy()
    if kind == "drive":
        gx = np.round(gx, 4)
    else:  # greyscale replicated to 3 channels: store one channel, rounded to 0.1
        gx = np.repeat(np.round(gx[..., :1], 1), 3, axis=-1)
    g_js = run_tfjs(out_dir, gx)  # expected outputs for exactly the stored inputs
    golden = {
        "model": cfg["name"],
        "input_shape": list(x.shape[1:]),
        "inputs_layout": "flat, row-major"
        if kind == "drive"
        else "flat HxW single channel; repeat to 3 channels",
        "inputs": [(g if kind == "drive" else g[..., 0]).ravel().tolist() for g in gx],
        "expected": np.round(g_js, 5).tolist(),
        "expected_float_keras": np.round(model.predict(gx, verbose=0).reshape(len(gx), -1), 5).tolist(),
        "tolerance": 1e-3,
    }
    (out_dir / "golden.json").write_text(json.dumps(golden) + "\n")

    manifest_path = dest / "manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {"models": {}}
    entry = {
        "path": f"models/{cfg['name']}/model.json",
        "format": "tfjs_graph_model",
        "version": version,
        "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "input_shape": [None, *x.shape[1:]],
        "output": cfg["output"],
        "dataset": dataset,
        "export_checks": checks,
    }
    if kind == "drive":
        entry["classes"] = report["classes"]
        entry["channels"] = report["input"]["channels"]
        entry["preprocess"] = (
            "ml/driving_events/preprocess.py (50 Hz, 2 s windows, vehicle frame, 5 Hz low-pass)"
        )
        checks["eval_note"] = "windows from all trips, training ones included: checks quantisation only"
        entry["metrics"] = {
            "loto_macro_f1": report["model_oof"]["macro_f1"],
            "rules_macro_f1_same_windows": report["rules_oof"]["macro_f1"],
        }
    else:
        entry["threshold"] = threshold
        entry["input_range"] = "0-255 greyscale replicated to 3 channels"
        entry["crop"] = "ml/eye_yawn/crops.py (see crop_spec.json)"
        entry["metrics"] = {"test": report["test"]}
    manifest["models"][cfg["name"]] = entry
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
    if kind != "drive":
        from eye_yawn.crops import crop_spec

        (dest / "crop_spec.json").write_text(json.dumps(crop_spec(), indent=2) + "\n")
    print(f"packaged {cfg['name']} → {out_dir}")
    return entry


def main() -> None:
    ap = argparse.ArgumentParser(description="Export, verify and package a trained model")
    ap.add_argument("--kind", choices=sorted(KINDS), required=True)
    ap.add_argument("--run", type=Path, required=True, help="training output folder")
    ap.add_argument("--dest", type=Path, default=Path("out/models"))
    ap.add_argument("--version", default=time.strftime("%Y.%m.%d"))
    ap.add_argument("--limit", type=int, default=600, help="held-out inputs to compare")
    ap.add_argument("--dataset", default="", help="dataset name/version for the manifest")
    args = ap.parse_args()
    entry = package(args.kind, args.run, args.dest, args.version, args.limit, args.dataset)
    if not (entry["export_checks"]["quantization_ok"] and entry["export_checks"]["size_ok"]):
        raise SystemExit("export checks failed: see export_checks in manifest.json")


if __name__ == "__main__":
    main()
