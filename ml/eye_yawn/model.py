"""MobileNetV2 binary classifier (alpha 0.35 by default), docs/MODELS_AND_TRAINING.md §2.

Input is uint8-range greyscale replicated to 3 channels (0–255 floats); the model rescales to
MobileNetV2's [-1, 1] internally, so the phone feeds raw crop pixels.
"""

from __future__ import annotations


def build_model(size: int, name: str, weights: str | None = "imagenet", alpha: float = 0.35):
    """``alpha`` is the width multiplier: 0.35 ≈ 0.9 MB, 0.75 ≈ 2.8 MB, 1.0 ≈ 4.5 MB as float16."""
    import keras
    from keras import layers

    inp = keras.Input((size, size, 3), name="crop")
    x = layers.Rescaling(1 / 127.5, offset=-1.0, name="to_unit_range")(inp)
    base = keras.applications.MobileNetV2(
        input_shape=(size, size, 3), alpha=alpha, include_top=False, weights=weights
    )
    base.trainable = False
    x = base(x, training=False)  # BatchNorm stays in inference mode even when fine-tuning
    x = layers.GlobalAveragePooling2D()(x)
    x = layers.Dropout(0.2)(x)
    out = layers.Dense(1, activation="sigmoid", name="p_positive")(x)
    model = keras.Model(inp, out, name=name)
    model.base = base  # handle for unfreezing in stage 2
    return model


def unfreeze_last(model, n_layers: int = 30) -> None:
    base = model.base
    base.trainable = True
    for layer in base.layers[:-n_layers]:
        layer.trainable = False
    for layer in base.layers[-n_layers:]:
        if layer.__class__.__name__ == "BatchNormalization":
            layer.trainable = False
