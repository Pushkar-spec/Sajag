"""Keras → SavedModel → TF.js graph model, with weight quantisation.

    python -m export.tfjs --model out/eye_state/eye_state.keras --out out/tfjs/eye_state --quantize uint8

Why a graph model: Keras 3 ``.keras`` files are not readable by the TF.js *layers* converter,
while the SavedModel route works with any TF 2.x. Load it on the phone with
``tf.loadGraphModel('/models/eye_state/model.json')``.

``tensorflowjs`` 4.22 hard-imports JAX, TF Decision Forests and TF Hub even though the SavedModel
path uses none of them, and installing them can replace Colab's TensorFlow. ``_import_converter``
registers empty stand-ins for any that are missing *after* TensorFlow and Keras are loaded, then
imports the converter. Install with ``pip install --no-deps tensorflowjs==4.22.0`` plus a
``tf_keras`` matching the installed TensorFlow (the notebooks do this).
"""

from __future__ import annotations

import argparse
import shutil
import sys
import tempfile
import types
from pathlib import Path


def _import_converter():
    import keras  # noqa: F401  (load real Keras before stubbing JAX, or Keras thinks JAX exists)
    import keras.callbacks  # noqa: F401
    import tensorflow  # noqa: F401

    stubs = (
        "tensorflow_decision_forests",
        "tensorflow_hub",
        "jax",
        "jax.experimental",
        "jax.experimental.jax2tf",
    )
    for name in stubs:
        if name in sys.modules:
            continue
        try:
            __import__(name)
        except Exception:  # ImportError, or tensorflow_hub failing on a missing pkg_resources
            sys.modules[name] = types.ModuleType(name)
    from tensorflowjs.converters import converter

    return converter


def convert(model_path: Path, out_dir: Path, quantize: str = "uint8") -> Path:
    """Writes ``model.json`` + weight shards to ``out_dir``. ``quantize``: uint8, float16 or none."""
    import keras

    converter = _import_converter()
    model = keras.models.load_model(model_path, compile=False)
    out_dir = Path(out_dir)
    if out_dir.exists():
        shutil.rmtree(out_dir)
    with tempfile.TemporaryDirectory() as tmp:
        sm = Path(tmp) / "saved_model"
        model.export(str(sm), verbose=False)
        args = ["--input_format=tf_saved_model", "--output_format=tfjs_graph_model"]
        if quantize == "uint8":
            args.append("--quantize_uint8=*")
        elif quantize == "float16":
            args.append("--quantize_float16=*")
        argv = sys.argv
        try:
            sys.argv = ["tensorflowjs_converter", *args, str(sm), str(out_dir)]
            converter.pip_main()
        finally:
            sys.argv = argv
    return out_dir


def folder_size(path: Path) -> int:
    return sum(p.stat().st_size for p in Path(path).rglob("*") if p.is_file())


def main() -> None:
    ap = argparse.ArgumentParser(description="Convert a Keras model to a TF.js graph model")
    ap.add_argument("--model", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--quantize", choices=["uint8", "float16", "none"], default="uint8")
    args = ap.parse_args()
    out = convert(args.model, args.out, args.quantize)
    print(f"wrote {out} ({folder_size(out) / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
