"""Train and evaluate the Sajag driving-event 1D-CNN.

    python -m driving_events.train --ferreira /path/to/driverBehaviorDataset/data --out out/driving_events

Evaluation is leave-one-trip-out (docs/MODELS_AND_TRAINING.md §3): every trip is predicted by a
model that never saw it, and the pooled out-of-fold predictions give the headline macro-F1. The
same windows are scored by the app's rules (``preprocess.rules_baseline``) for comparison. A
final model is then trained on every trip and saved for export.
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np

from .augment import augment
from .preprocess import CHANNELS, CLASSES, FS_HZ, HOP, WINDOW, rules_baseline

Dataset = dict[str, tuple[np.ndarray, np.ndarray, np.ndarray]]


def _metrics(y_true: np.ndarray, y_pred: np.ndarray) -> dict:
    from sklearn.metrics import confusion_matrix, f1_score

    present = sorted(set(y_true.tolist()))
    per = f1_score(y_true, y_pred, labels=list(range(len(CLASSES))), average=None, zero_division=0)
    return {
        "macro_f1": float(f1_score(y_true, y_pred, labels=present, average="macro", zero_division=0)),
        "per_class_f1": {CLASSES[i]: round(float(per[i]), 3) for i in present},
        "support": {CLASSES[i]: int((y_true == i).sum()) for i in present},
        "confusion_matrix": confusion_matrix(y_true, y_pred, labels=list(range(len(CLASSES)))).tolist(),
        "labels": list(CLASSES),
    }


def _train_set(data: Dataset, trips: list[str], rng: np.random.Generator, normal_ratio: float, n_aug: int):
    xs, ys = [], []
    for t in trips:
        w, y, gap = data[t]
        events = np.flatnonzero(y != 0)
        normals = np.flatnonzero(y == 0)
        cap = max(int(normal_ratio * max(len(events), 1)), np.count_nonzero(~gap & (y == 0)))
        normals = rng.choice(normals, min(cap, len(normals)), replace=False) if len(normals) else normals
        idx = np.concatenate([events, normals]).astype(int)
        xs.append(w[idx])
        ys.append(y[idx])
    x, y = np.concatenate(xs), np.concatenate(ys)
    aug_x = [x] + [np.stack([augment(v, rng) for v in x]) for _ in range(n_aug)]
    return np.concatenate(aug_x), np.tile(y, n_aug + 1)


def _fit(x: np.ndarray, y: np.ndarray, epochs: int, seed: int):
    import keras

    from .model import build_model

    keras.utils.set_random_seed(seed)
    model = build_model(channel_std=x.reshape(-1, x.shape[-1]).std(0) + 1e-6)
    counts = np.bincount(y, minlength=len(CLASSES)).astype(float)
    weights = {i: float(len(y) / (len(CLASSES) * c)) for i, c in enumerate(counts) if c > 0}
    model.compile(
        optimizer=keras.optimizers.Adam(1e-3),
        loss="sparse_categorical_crossentropy",
        metrics=["accuracy"],
    )
    model.fit(x, y, epochs=epochs, batch_size=64, class_weight=weights, verbose=0, shuffle=True)
    return model


def run(data: Dataset, out: Path, epochs: int, seed: int, normal_ratio: float, n_aug: int) -> dict:
    rng = np.random.default_rng(seed)
    trips = sorted(data)
    oof_true, oof_pred, oof_rules, folds = [], [], [], []
    for held in trips:
        train_trips = [t for t in trips if t != held]
        x, y = _train_set(data, train_trips, rng, normal_ratio, n_aug)
        model = _fit(x, y, epochs, seed)
        w, yt, _ = data[held]
        pred = model.predict(w, verbose=0).argmax(1)
        rules = np.array([rules_baseline(v) for v in w])
        folds.append({"held_out_trip": held, "model": _metrics(yt, pred), "rules": _metrics(yt, rules)})
        oof_true.append(yt)
        oof_pred.append(pred)
        oof_rules.append(rules)
        print(
            f"fold {held}: model macro-F1 {folds[-1]['model']['macro_f1']:.3f}  "
            f"rules {folds[-1]['rules']['macro_f1']:.3f}"
        )
    yt, yp, yr = (np.concatenate(a) for a in (oof_true, oof_pred, oof_rules))

    x, y = _train_set(data, trips, rng, normal_ratio, n_aug)
    final = _fit(x, y, epochs, seed)
    out.mkdir(parents=True, exist_ok=True)
    final.save(out / "driving_events.keras")
    # Held-back evaluation windows for the export check (verify.py), natural class mix.
    all_w = np.concatenate([data[t][0] for t in trips])
    all_y = np.concatenate([data[t][1] for t in trips])
    np.savez_compressed(out / "eval_windows.npz", x=all_w, y=all_y)

    report = {
        "model": "driving_events",
        "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "input": {"shape": [WINDOW, len(CHANNELS)], "channels": list(CHANNELS), "fs_hz": FS_HZ, "hop": HOP},
        "classes": list(CLASSES),
        "evaluation": "leave-one-trip-out, pooled out-of-fold windows",
        "trips": {
            t: {
                "windows": int(len(data[t][1])),
                "per_class": np.bincount(data[t][1], minlength=len(CLASSES)).tolist(),
            }
            for t in trips
        },
        "model_oof": _metrics(yt, yp),
        "rules_oof": _metrics(yt, yr),
        "folds": folds,
        "params": final.count_params(),
        "training": {"epochs": epochs, "seed": seed, "normal_ratio": normal_ratio, "augment_copies": n_aug},
    }
    (out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    m, r = report["model_oof"]["macro_f1"], report["rules_oof"]["macro_f1"]
    print(f"pooled macro-F1: model {m:.3f}  rules {r:.3f}")
    return report


def main() -> None:
    ap = argparse.ArgumentParser(description="Train the Sajag driving-event 1D-CNN")
    ap.add_argument(
        "--ferreira", type=Path, help="driverBehaviorDataset/data folder (one sub-folder per trip)"
    )
    ap.add_argument(
        "--phone-csv",
        type=Path,
        nargs="*",
        default=[],
        help="extra phone-frame trips in the generic CSV format (see generic_csv.py)",
    )
    ap.add_argument("--phone-config", type=Path, help="JSON column/label map for --phone-csv")
    ap.add_argument("--out", type=Path, default=Path("out/driving_events"))
    ap.add_argument("--epochs", type=int, default=40)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument(
        "--normal-ratio",
        type=float,
        default=3.0,
        help="normal windows kept per event window when training (all are kept for evaluation)",
    )
    ap.add_argument("--augment-copies", type=int, default=3)
    args = ap.parse_args()

    data: Dataset = {}
    if args.ferreira:
        from .ferreira import load_dataset

        data.update({f"ferreira_{k}": v for k, v in load_dataset(args.ferreira).items()})
    if args.phone_csv:
        from .generic_csv import load_trips

        data.update(load_trips(args.phone_csv, json.loads(args.phone_config.read_text())))
    if len(data) < 2:
        raise SystemExit("need at least two trips (leave-one-trip-out)")
    run(data, args.out, args.epochs, args.seed, args.normal_ratio, args.augment_copies)


if __name__ == "__main__":
    main()
