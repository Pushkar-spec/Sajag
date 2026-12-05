"""Train the eye-state or yawn MobileNetV2 on an indexed dataset.

    python -m eye_yawn.train --task eye  --index out/eye_index.json  --out out/eye_state
    python -m eye_yawn.train --task yawn --index out/yawn_index.json --out out/yawn

The index JSON is written by the notebook (``prepare`` step): ``{"train": [...], "val": [...],
"test": [...]}`` of ``{"path", "label", "group"}``. Two-stage training (frozen backbone, then the
last 30 layers at a low learning rate), early stopping on validation AUC, decision threshold
chosen on validation, metrics reported on the held-out test groups only.
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np

from .crops import EYE_SIZE, MOUTH_SIZE

TASKS = {
    "eye": {"size": EYE_SIZE, "name": "eye_state", "positive": "closed"},
    "yawn": {"size": MOUTH_SIZE, "name": "yawn", "positive": "yawning"},
}


def make_ds(rows: list[dict], size: int, batch: int, training: bool, augment=None, seed: int = 0):
    import tensorflow as tf

    paths = [r["path"] for r in rows]
    labels = np.array([r["label"] for r in rows], np.float32)

    def load(path, label):
        raw = tf.io.read_file(path)
        img = tf.io.decode_image(raw, channels=1, expand_animations=False)
        img = tf.image.resize(tf.cast(img, tf.float32), [size, size], method="bilinear")
        img = tf.tile(img, [1, 1, 3])
        return tf.ensure_shape(img, [size, size, 3]), label

    ds = tf.data.Dataset.from_tensor_slices((paths, labels))
    if training:
        ds = ds.shuffle(min(len(paths), 50_000), seed=seed, reshuffle_each_iteration=True)
    ds = ds.map(load, num_parallel_calls=tf.data.AUTOTUNE)
    if training and augment is not None:
        ds = ds.map(augment, num_parallel_calls=tf.data.AUTOTUNE)
    return ds.batch(batch).prefetch(tf.data.AUTOTUNE)


def best_threshold(y: np.ndarray, p: np.ndarray) -> float:
    """Threshold that maximises F1 on validation."""
    best_t, best_f = 0.5, -1.0
    # Visit thresholds from 0.5 outwards so ties keep the one nearest 0.5.
    for t in sorted(np.linspace(0.05, 0.95, 91), key=lambda v: abs(v - 0.5)):
        pred = p >= t
        tp = np.sum(pred & (y == 1))
        f = 2 * tp / max(1, 2 * tp + np.sum(pred & (y == 0)) + np.sum(~pred & (y == 1)))
        if f > best_f + 1e-9:
            best_t, best_f = float(t), float(f)
    return round(best_t, 2)


def evaluate(y: np.ndarray, p: np.ndarray, t: float) -> dict:
    from sklearn.metrics import accuracy_score, confusion_matrix, f1_score, roc_auc_score

    pred = (p >= t).astype(int)
    return {
        "n": int(len(y)),
        "positives": int(y.sum()),
        "threshold": round(t, 3),
        "accuracy": round(float(accuracy_score(y, pred)), 4),
        "f1": round(float(f1_score(y, pred, zero_division=0)), 4),
        "auc": round(float(roc_auc_score(y, p)), 4) if 0 < y.sum() < len(y) else None,
        "confusion_matrix": confusion_matrix(y, pred, labels=[0, 1]).tolist(),
    }


def train(
    index: dict,
    task: str,
    out: Path,
    batch: int,
    epochs_head: int,
    epochs_fine: int,
    seed: int,
    weights: str | None,
) -> dict:
    import keras

    from .augment import make_augment
    from .model import build_model, unfreeze_last

    cfg = TASKS[task]
    size = cfg["size"]
    keras.utils.set_random_seed(seed)
    tr = make_ds(index["train"], size, batch, True, make_augment(size), seed)
    va = make_ds(index["val"], size, batch, False)
    te = make_ds(index["test"], size, batch, False)

    y_tr = np.array([r["label"] for r in index["train"]])
    pos = max(1, int(y_tr.sum()))
    neg = max(1, len(y_tr) - pos)
    class_weight = {0: len(y_tr) / (2 * neg), 1: len(y_tr) / (2 * pos)}

    model = build_model(size, cfg["name"], weights=weights)
    auc = keras.metrics.AUC(name="auc")
    stop = keras.callbacks.EarlyStopping(monitor="val_auc", mode="max", patience=3, restore_best_weights=True)

    t0 = time.time()
    model.compile(keras.optimizers.Adam(1e-3), "binary_crossentropy", metrics=["accuracy", auc])
    h1 = model.fit(tr, validation_data=va, epochs=epochs_head, class_weight=class_weight, verbose=2)
    unfreeze_last(model, 30)
    model.compile(
        keras.optimizers.Adam(1e-5),
        "binary_crossentropy",
        metrics=["accuracy", keras.metrics.AUC(name="auc")],
    )
    h2 = model.fit(
        tr, validation_data=va, epochs=epochs_fine, class_weight=class_weight, callbacks=[stop], verbose=2
    )

    def predict(ds, rows):
        return model.predict(ds, verbose=0).ravel(), np.array([r["label"] for r in rows])

    p_va, y_va = predict(va, index["val"])
    p_te, y_te = predict(te, index["test"])
    thr = best_threshold(y_va, p_va)

    out.mkdir(parents=True, exist_ok=True)
    model.save(out / f"{cfg['name']}.keras")
    take = np.random.default_rng(seed).choice(
        len(index["test"]), min(2000, len(index["test"])), replace=False
    )
    sample = [index["test"][int(i)] for i in take]
    report = {
        "model": cfg["name"],
        "task": task,
        "positive_class": cfg["positive"],
        "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "input": {"shape": [size, size, 3], "range": "0-255 greyscale x3"},
        "split_sizes": {k: len(v) for k, v in index.items() if k in ("train", "val", "test")},
        "split_groups": {
            k: len({r["group"] for r in v}) for k, v in index.items() if k in ("train", "val", "test")
        },
        "source": index.get("source", {}),
        "val": evaluate(y_va, p_va, thr),
        "test": evaluate(y_te, p_te, thr),
        "threshold": thr,
        "history": {
            "head": {k: [round(float(x), 4) for x in v] for k, v in h1.history.items()},
            "fine": {k: [round(float(x), 4) for x in v] for k, v in h2.history.items()},
        },
        "train_minutes": round((time.time() - t0) / 60, 1),
        "params": model.count_params(),
    }
    (out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    (out / "eval_sample.json").write_text(json.dumps(sample) + "\n")
    t = report["test"]
    print(f"{cfg['name']}: test acc {t['accuracy']}  F1 {t['f1']}  AUC {t['auc']}  (threshold {thr:.2f})")
    return report


def main() -> None:
    ap = argparse.ArgumentParser(description="Train the Sajag eye-state / yawn model")
    ap.add_argument("--task", choices=sorted(TASKS), required=True)
    ap.add_argument("--index", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--batch", type=int, default=128)
    ap.add_argument("--epochs-head", type=int, default=5)
    ap.add_argument("--epochs-fine", type=int, default=10)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--no-imagenet", action="store_true", help="random init (offline smoke tests only)")
    args = ap.parse_args()
    index = json.loads(args.index.read_text())
    train(
        index,
        args.task,
        args.out,
        args.batch,
        args.epochs_head,
        args.epochs_fine,
        args.seed,
        None if args.no_imagenet else "imagenet",
    )


if __name__ == "__main__":
    main()
