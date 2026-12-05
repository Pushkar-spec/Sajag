"""Phase 2 (native / in-car): Keras → TFLite, optionally full-integer int8.

    python -m export.to_tflite --model out/eye_state/eye_state.keras --out out/eye_state.tflite --int8 \\
        --representative out/eye_state/eval_sample.json

The representative set calibrates activation ranges; 200 held-out inputs are plenty.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np


def main() -> None:
    import keras
    import tensorflow as tf

    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--model", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--int8", action="store_true")
    ap.add_argument(
        "--representative",
        type=Path,
        help="eval_sample.json (images) or eval_windows.npz (driving) from the training run",
    )
    args = ap.parse_args()

    model = keras.models.load_model(args.model, compile=False)
    conv = tf.lite.TFLiteConverter.from_keras_model(model)
    if args.int8:
        if not args.representative:
            raise SystemExit("--int8 needs --representative")
        if args.representative.suffix == ".npz":
            rep = np.load(args.representative)["x"][:200]
        else:
            from eye_yawn.train import make_ds

            rows = json.loads(args.representative.read_text())[:200]
            size = model.input_shape[1]
            rep = np.concatenate([b[0].numpy() for b in make_ds(rows, size, 64, False)])
        conv.optimizations = [tf.lite.Optimize.DEFAULT]
        conv.representative_dataset = lambda: ([r[None].astype(np.float32)] for r in rep)
        conv.target_spec.supported_ops = [tf.lite.OpsSet.TFLITE_BUILTINS_INT8]
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_bytes(conv.convert())
    print(f"wrote {args.out} ({args.out.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
