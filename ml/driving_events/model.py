"""1D-CNN architecture from docs/MODELS_AND_TRAINING.md §3 (≈30k parameters)."""

from __future__ import annotations

from .preprocess import CHANNELS, CLASSES, WINDOW


def build_model(channel_std=None, n_classes: int = len(CLASSES)):
    """``channel_std`` (6,) scales g and deg/s channels to similar ranges inside the model, so the
    phone feeds raw ``preprocess.py`` output with no extra normalisation step."""
    import keras
    import numpy as np
    from keras import layers

    std = np.ones(len(CHANNELS)) if channel_std is None else np.asarray(channel_std, dtype=float)
    inp = keras.Input((WINDOW, len(CHANNELS)), name="imu_window")
    x = layers.Normalization(mean=[0.0] * len(CHANNELS), variance=(std**2).tolist(), name="scale")(inp)
    x = layers.Conv1D(32, 5, activation="relu", padding="same")(x)
    x = layers.BatchNormalization()(x)
    x = layers.MaxPooling1D(2)(x)
    x = layers.Conv1D(64, 5, activation="relu", padding="same")(x)
    x = layers.BatchNormalization()(x)
    x = layers.MaxPooling1D(2)(x)
    x = layers.Conv1D(64, 3, activation="relu", padding="same")(x)
    x = layers.GlobalAveragePooling1D()(x)
    x = layers.Dropout(0.3)(x)
    out = layers.Dense(n_classes, activation="softmax", name="event_probs")(x)
    return keras.Model(inp, out, name="sajag_driving_events")
