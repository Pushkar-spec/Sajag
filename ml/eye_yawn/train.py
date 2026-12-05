"""Train the eye-state or yawn MobileNetV2 on an indexed dataset.

    python -m eye_yawn.train --task eye  --index out/eye_index.json  --out out/eye_state \\
        --alpha 0.75 --unfreeze 80 --max-fpr 0.05 --calib-n 30
    python -m eye_yawn.train --task yawn --index out/yawn_index.json --out out/yawn --loso

The index JSON is written by ``prepare``: ``{"train", "val", "test", "all"}`` lists of
``{"path", "label", "group", "source", "mar"}``.

Training: frozen backbone for the head, then the last ``--unfreeze`` layers with a cosine-decayed
learning rate, early stopping on validation AUC. Decision threshold chosen on validation, either
for best F1 or (``--max-fpr``) for the most recall while calling at most that share of negatives
positive, because a false "eyes closed" is a false alarm for the driver.

Evaluation never touches the training people:

- default: the held-out test people from the index;
- ``--loso``: leave-one-person-out over every person in the main dataset (extra training-only
  data is always in train), pooled; then a final model is trained for export;
- ``--calib-n N``: also simulates the app's 10 s calibration (eyes open) by giving each test
  person a personal threshold from N of their own open-eye images, scored on the rest.

What it must never do: put a person in both train and test, or tune anything on test.
"""

from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path

import numpy as np

from .crops import EYE_SIZE, MOUTH_SIZE

TASKS = {
    "eye": {"size": EYE_SIZE, "name": "eye_state", "positive": "closed", "target": {"accuracy": 0.95}},
    "yawn": {"size": MOUTH_SIZE, "name": "yawn", "positive": "yawning", "target": {"f1": 0.85}},
}


def make_ds(rows: list[dict], size: int, batch: int, training: bool, augment=None, seed: int = 0, cache=True):
    """Decoded crops are cached as uint8 greyscale (64×64: 4 KB each), so only the first epoch
    reads and decodes PNGs; augmentation still runs fresh every epoch."""
    import tensorflow as tf

    paths = [r["path"] for r in rows]
    labels = np.array([r["label"] for r in rows], np.float32)

    def load(path, label):
        raw = tf.io.read_file(path)
        img = tf.io.decode_image(raw, channels=1, expand_animations=False)
        img = tf.image.resize(tf.cast(img, tf.float32), [size, size], method="bilinear")
        img = tf.cast(tf.clip_by_value(tf.round(img), 0, 255), tf.uint8)
        return tf.ensure_shape(img, [size, size, 1]), label

    def to_rgb(img, label):
        return tf.tile(tf.cast(img, tf.float32), [1, 1, 3]), label

    ds = tf.data.Dataset.from_tensor_slices((paths, labels)).map(load, num_parallel_calls=tf.data.AUTOTUNE)
    if cache:
        ds = ds.cache()
    if training:
        ds = ds.shuffle(min(len(paths), 100_000), seed=seed, reshuffle_each_iteration=True)
    ds = ds.map(to_rgb, num_parallel_calls=tf.data.AUTOTUNE)
    if training and augment is not None:
        ds = ds.map(augment, num_parallel_calls=tf.data.AUTOTUNE)
    return ds.batch(batch).prefetch(tf.data.AUTOTUNE)


def pick_threshold(y: np.ndarray, p: np.ndarray, max_fpr: float | None = None) -> float:
    """Best-F1 threshold, or with ``max_fpr`` the lowest threshold (most recall) whose share of
    negatives called positive is at most ``max_fpr``."""
    grid = np.round(np.linspace(0.05, 0.95, 181), 3)
    neg, pos = y == 0, y == 1
    if max_fpr is not None:
        for t in grid:
            if np.mean(p[neg] >= t) <= max_fpr:
                return float(t)
        return 0.95
    best_t, best_f = 0.5, -1.0
    for t in sorted(grid, key=lambda v: abs(v - 0.5)):  # ties keep the one nearest 0.5
        pred = p >= t
        tp = np.sum(pred & pos)
        f = 2 * tp / max(1, 2 * tp + np.sum(pred & neg) + np.sum(~pred & pos))
        if f > best_f + 1e-9:
            best_t, best_f = float(t), float(f)
    return best_t


def _rate(mask: np.ndarray, pred: np.ndarray) -> float | None:
    return round(float(np.mean(pred[mask])), 4) if mask.any() else None


def evaluate(y: np.ndarray, p: np.ndarray, t: float, groups: list[str] | None = None) -> dict:
    from sklearn.metrics import accuracy_score, confusion_matrix, f1_score, roc_auc_score

    pred = (p >= t).astype(int)
    per_group = {}
    if groups is not None:  # one person can dominate a small test split: show each one
        g = np.array(groups)
        for name in sorted(set(groups)):
            m = g == name
            per_group[name] = {
                "n": int(m.sum()),
                "accuracy": round(float(np.mean(pred[m] == y[m])), 4),
                "false_positive_rate": _rate(y[m] == 0, pred[m]),
                "recall": _rate(y[m] == 1, pred[m]),
            }
    return {
        "n": int(len(y)),
        "positives": int(y.sum()),
        "threshold": round(t, 3),
        "accuracy": round(float(accuracy_score(y, pred)), 4),
        "f1": round(float(f1_score(y, pred, zero_division=0)), 4),
        "false_positive_rate": _rate(y == 0, pred),
        "recall": _rate(y == 1, pred),
        "auc": round(float(roc_auc_score(y, p)), 4) if 0 < y.sum() < len(y) else None,
        "confusion_matrix": confusion_matrix(y, pred, labels=[0, 1]).tolist(),
        **({"per_group": per_group} if per_group else {}),
    }


def calibrated(y: np.ndarray, p: np.ndarray, groups: list[str], t: float, n: int, seed: int) -> dict:
    """Simulates the app's 10 s eyes-open calibration: each person's threshold becomes
    ``max(t, 95th percentile of p on n of their open-eye images + 0.05)`` (capped at 0.95), and
    the remaining images are scored with it. People with too few open images keep ``t``."""
    rng = np.random.default_rng(seed)
    g = np.array(groups)
    keep = np.ones(len(y), bool)
    t_person = np.full(len(y), t)
    personal = {}
    for name in sorted(set(groups)):
        idx_open = np.flatnonzero((g == name) & (y == 0))
        if len(idx_open) < n + 10:
            personal[name] = round(t, 3)
            continue
        cal = rng.choice(idx_open, n, replace=False)
        keep[cal] = False
        tp = float(min(0.95, max(t, np.quantile(p[cal], 0.95) + 0.05)))
        t_person[g == name] = tp
        personal[name] = round(tp, 3)
    margin = p - t_person + 0.5  # threshold 0.5 on the margin == personal threshold on p
    out = evaluate(y[keep], margin[keep], 0.5, list(g[keep]))
    out.pop("auc", None)  # AUC of a margin mix is not meaningful
    out["threshold"] = "personal"
    out["personal_thresholds"] = personal
    out["calibration_images_per_person"] = n
    return out


def fit_one(train_rows, val_rows, cfg, args, seed):
    import keras

    from .augment import make_augment
    from .model import build_model, unfreeze_last

    size = cfg["size"]
    keras.utils.set_random_seed(seed)
    tr = make_ds(train_rows, size, args.batch, True, make_augment(size), seed)
    va = make_ds(val_rows, size, args.batch, False)
    y_tr = np.array([r["label"] for r in train_rows])
    pos = max(1, int(y_tr.sum()))
    neg = max(1, len(y_tr) - pos)
    class_weight = {0: len(y_tr) / (2 * neg), 1: len(y_tr) / (2 * pos)}

    weights = None if args.no_imagenet else "imagenet"
    model = build_model(size, cfg["name"], weights=weights, alpha=args.alpha)
    model.compile(
        keras.optimizers.Adam(1e-3),
        "binary_crossentropy",
        metrics=["accuracy", keras.metrics.AUC(name="auc")],
    )
    h1 = model.fit(tr, validation_data=va, epochs=args.epochs_head, class_weight=class_weight, verbose=2)

    unfreeze_last(model, args.unfreeze)
    steps = max(1, math.ceil(len(train_rows) / args.batch)) * max(1, args.epochs_fine)
    lr = keras.optimizers.schedules.CosineDecay(args.fine_lr, decay_steps=steps, alpha=0.05)
    model.compile(
        keras.optimizers.Adam(lr), "binary_crossentropy", metrics=["accuracy", keras.metrics.AUC(name="auc")]
    )
    stop = keras.callbacks.EarlyStopping(monitor="val_auc", mode="max", patience=4, restore_best_weights=True)
    h2 = model.fit(
        tr,
        validation_data=va,
        epochs=args.epochs_fine,
        class_weight=class_weight,
        callbacks=[stop],
        verbose=2,
    )
    p_va = model.predict(va, verbose=0).ravel()
    y_va = np.array([r["label"] for r in val_rows])
    t = pick_threshold(y_va, p_va, args.max_fpr)
    hist = {
        "head": {k: [round(float(x), 4) for x in v] for k, v in h1.history.items()},
        "fine": {k: [round(float(x), 4) for x in v] for k, v in h2.history.items()},
    }
    return model, t, evaluate(y_va, p_va, t, [r["group"] for r in val_rows]), hist


def predict(model, rows, size, batch) -> np.ndarray:
    return model.predict(make_ds(rows, size, batch, False, cache=False), verbose=0).ravel()


def train(index: dict, task: str, out: Path, args) -> dict:
    cfg = TASKS[task]
    size = cfg["size"]
    t0 = time.time()
    folds = []

    if args.loso:
        rows = index.get("all") or (index["train"] + index["val"] + index["test"])
        main = [r for r in rows if r.get("source", "main") == "main"]
        extra = [r for r in rows if r.get("source", "main") != "main"]
        people = sorted({r["group"] for r in main})
        if len(people) < 3:
            raise SystemExit(f"--loso needs at least 3 people, got {len(people)}")
        ys, margins, gs = [], [], []
        for k, held in enumerate(people):
            val_person = people[(k + 1) % len(people)]
            te = [r for r in main if r["group"] == held]
            va = [r for r in main if r["group"] == val_person]
            tr = [r for r in main if r["group"] not in (held, val_person)] + extra
            print(
                f"\n=== fold {k + 1}/{len(people)}: test {held}, val {val_person}, train {len(tr)} images ==="
            )
            model, t, val_m, _ = fit_one(tr, va, cfg, args, args.seed + k)
            p = predict(model, te, size, args.batch)
            y = np.array([r["label"] for r in te])
            fold = {"test_person": held, "val_person": val_person, "threshold": t, "test": evaluate(y, p, t)}
            folds.append(fold)
            ft = fold["test"]
            print(f"fold {held}: acc {ft['accuracy']}  F1 {ft['f1']}  AUC {ft['auc']}")
            ys.append(y)
            margins.append(p - t + 0.5)
            gs += [held] * len(y)
        test = evaluate(np.concatenate(ys), np.concatenate(margins), 0.5, gs)
        test["note"] = "pooled leave-one-person-out; each fold used its own validation threshold"
        # Final model for export: every person except the index's validation person, plus extra.
        val_rows = index["val"]
        val_people = {r["group"] for r in val_rows}
        train_rows = [r for r in main if r["group"] not in val_people] + extra
        model, thr, val_m, hist = fit_one(train_rows, val_rows, cfg, args, args.seed)
        sample_rows = val_rows  # held out of the final weights: used only for the export check
        cal = None
    else:
        model, thr, val_m, hist = fit_one(index["train"], index["val"], cfg, args, args.seed)
        p_te = predict(model, index["test"], size, args.batch)
        y_te = np.array([r["label"] for r in index["test"]])
        groups = [r["group"] for r in index["test"]]
        test = evaluate(y_te, p_te, thr, groups)
        cal = calibrated(y_te, p_te, groups, thr, args.calib_n, args.seed) if args.calib_n else None
        sample_rows = index["test"]

    out.mkdir(parents=True, exist_ok=True)
    model.save(out / f"{cfg['name']}.keras")
    take = np.random.default_rng(args.seed).choice(
        len(sample_rows), min(2000, len(sample_rows)), replace=False
    )
    sample = [sample_rows[int(i)] for i in take]

    def meets(m: dict | None) -> bool | None:
        return None if m is None else all((m.get(k) or 0) >= v for k, v in cfg["target"].items())

    report = {
        "model": cfg["name"],
        "task": task,
        "positive_class": cfg["positive"],
        "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "input": {"shape": [size, size, 3], "range": "0-255 greyscale x3"},
        "training": {
            k: getattr(args, k)
            for k in (
                "alpha",
                "unfreeze",
                "fine_lr",
                "epochs_head",
                "epochs_fine",
                "batch",
                "max_fpr",
                "seed",
                "loso",
            )
        },
        "operating_point": f"max false-positive rate {args.max_fpr} on val"
        if args.max_fpr
        else "best F1 on val",
        "split_sizes": {k: len(v) for k, v in index.items() if k in ("train", "val", "test")},
        "split_groups": {
            k: len({r["group"] for r in v if r.get("source", "main") == "main"})
            for k, v in index.items()
            if k in ("train", "val", "test")
        },
        "source": index.get("source", {}),
        "val": val_m,
        "test": test,
        **({"calibrated": cal} if cal else {}),
        **({"folds": folds} if folds else {}),
        "threshold": thr,
        "target": cfg["target"],
        "meets_target": {"test": meets(test), "calibrated": meets(cal)},
        "history": hist,
        "train_minutes": round((time.time() - t0) / 60, 1),
        "params": model.count_params(),
    }
    (out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    (out / "eval_sample.json").write_text(json.dumps(sample) + "\n")
    line = f"{cfg['name']}: test acc {test['accuracy']}  F1 {test['f1']}  AUC {test['auc']}"
    line += f"  open-eye/negative false alarms {test['false_positive_rate']}  (threshold {thr:.2f})"
    print(line)
    if cal:
        print(
            f"  with personal calibration: acc {cal['accuracy']}  F1 {cal['f1']}  "
            f"false alarms {cal['false_positive_rate']}  recall {cal['recall']}"
        )
    print("  meets target:", report["meets_target"], cfg["target"])
    return report


def main() -> None:
    ap = argparse.ArgumentParser(description="Train the Sajag eye-state / yawn model")
    ap.add_argument("--task", choices=sorted(TASKS), required=True)
    ap.add_argument("--index", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--batch", type=int, default=128)
    ap.add_argument("--epochs-head", type=int, default=5)
    ap.add_argument("--epochs-fine", type=int, default=10)
    ap.add_argument("--alpha", type=float, default=0.35, help="MobileNetV2 width: 0.35, 0.5, 0.75 or 1.0")
    ap.add_argument("--unfreeze", type=int, default=30, help="backbone layers fine-tuned in stage 2")
    ap.add_argument("--fine-lr", type=float, default=1e-5, help="stage-2 start learning rate (cosine decay)")
    ap.add_argument(
        "--max-fpr", type=float, help="threshold: most recall with at most this negative error rate"
    )
    ap.add_argument("--calib-n", type=int, default=0, help="simulate personal calibration with N open images")
    ap.add_argument("--loso", action="store_true", help="leave-one-person-out evaluation (few people)")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--no-imagenet", action="store_true", help="random init (offline smoke tests only)")
    args = ap.parse_args()
    train(json.loads(args.index.read_text()), args.task, args.out, args)


if __name__ == "__main__":
    main()
