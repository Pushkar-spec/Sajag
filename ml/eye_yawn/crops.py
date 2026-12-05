"""Eye and mouth crops from MediaPipe Face Landmarker landmarks.

The phone runs the same landmarker (``app/public/models/face_landmarker.task``), so training and
inference crops are made the same way. The geometry below is the contract for the TypeScript port;
``crop_spec()`` exports it as JSON next to the models.

- Eye: bounding box of the eye contour, square (side = max(w, h)), expanded 20 %, 64×64.
- Mouth: bounding box of the outer lip contour, square, expanded 25 %, 96×96.
- Both: greyscale, replicated to 3 channels, uint8 0–255 (the model rescales internally).
  Greyscale keeps infrared MRL images and RGB phone frames in the same domain.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

RIGHT_EYE_CONTOUR = (33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246)
LEFT_EYE_CONTOUR = (362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398)
OUTER_LIPS = (61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185)

EYE_SIZE, EYE_EXPAND = 64, 0.20
MOUTH_SIZE, MOUTH_EXPAND = 96, 0.25

FACE_LANDMARKER_URL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"


def crop_spec() -> dict:
    return {
        "landmarker": FACE_LANDMARKER_URL,
        "eye": {"right": RIGHT_EYE_CONTOUR, "left": LEFT_EYE_CONTOUR, "size": EYE_SIZE, "expand": EYE_EXPAND},
        "mouth": {"outer_lips": OUTER_LIPS, "size": MOUTH_SIZE, "expand": MOUTH_EXPAND},
        "box": "square around the landmark bbox centre, side = max(w, h) * (1 + expand), in pixels",
        "colour": "greyscale (0.299 R + 0.587 G + 0.114 B) replicated to 3 channels, uint8 0-255",
        "resize": "bilinear",
        "eye_output": "p_closed = sigmoid output; average left and right eye",
        "mouth_output": "p_yawn = sigmoid output",
    }


def square_box(points_px: np.ndarray, expand: float) -> tuple[float, float, float]:
    """(cx, cy, side) of the expanded square around ``points_px`` (N, 2)."""
    lo, hi = points_px.min(0), points_px.max(0)
    cx, cy = (lo + hi) / 2
    side = float(max(hi - lo)) * (1 + expand)
    return float(cx), float(cy), max(side, 2.0)


def to_grey3(img: np.ndarray) -> np.ndarray:
    if img.ndim == 2:
        g = img
    elif img.shape[2] == 1:
        g = img[:, :, 0]
    else:  # RGB order
        g = img[:, :, 0] * 0.299 + img[:, :, 1] * 0.587 + img[:, :, 2] * 0.114
    g = np.clip(np.round(g), 0, 255).astype(np.uint8)
    return np.repeat(g[:, :, None], 3, axis=2)


def crop(img: np.ndarray, box: tuple[float, float, float], size: int) -> np.ndarray:
    """Crop the square ``box`` (zero padding outside the image) and resize to ``size``."""
    import cv2

    cx, cy, side = box
    half = side / 2
    src = np.float32([[cx - half, cy - half], [cx + half, cy - half], [cx - half, cy + half]])
    dst = np.float32([[0, 0], [size, 0], [0, size]])
    m = cv2.getAffineTransform(src, dst)
    out = cv2.warpAffine(img, m, (size, size), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
    return to_grey3(out)


def crops_from_landmarks(img: np.ndarray, lm_norm: np.ndarray) -> dict[str, np.ndarray]:
    """``lm_norm`` (478, 2) normalised landmarks → {"eye_left", "eye_right", "mouth"} crops."""
    h, w = img.shape[:2]
    px = lm_norm[:, :2] * np.array([w, h])
    return {
        "eye_right": crop(img, square_box(px[list(RIGHT_EYE_CONTOUR)], EYE_EXPAND), EYE_SIZE),
        "eye_left": crop(img, square_box(px[list(LEFT_EYE_CONTOUR)], EYE_EXPAND), EYE_SIZE),
        "mouth": crop(img, square_box(px[list(OUTER_LIPS)], MOUTH_EXPAND), MOUTH_SIZE),
    }


class Landmarker:
    """Thin wrapper over the MediaPipe Tasks Face Landmarker in IMAGE mode."""

    def __init__(self, model_path: Path):
        import mediapipe as mp
        from mediapipe.tasks.python import BaseOptions, vision

        self._mp = mp
        opts = vision.FaceLandmarkerOptions(
            base_options=BaseOptions(model_asset_path=str(model_path)),
            running_mode=vision.RunningMode.IMAGE,
            num_faces=1,
            min_face_detection_confidence=0.3,
        )
        self._lm = vision.FaceLandmarker.create_from_options(opts)

    def __call__(self, rgb: np.ndarray) -> np.ndarray | None:
        img = self._mp.Image(image_format=self._mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb))
        res = self._lm.detect(img)
        if not res.face_landmarks:
            return None
        return np.array([[p.x, p.y] for p in res.face_landmarks[0]], dtype=np.float32)

    def close(self) -> None:
        self._lm.close()


def download_landmarker(dest: Path) -> Path:
    import urllib.request

    dest = Path(dest)
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        urllib.request.urlretrieve(FACE_LANDMARKER_URL, dest)
    return dest


def build_crop_cache(
    items, out_dir: Path, part: str, landmarker_path: Path, limit_per_label: int | None = None
):
    """Run the landmarker over face images and write ``part`` crops ("mouth" or "eye") as PNGs.

    Returns new items pointing at the crops (faces that are not found are skipped and counted).
    Eye crops write both eyes as separate samples with the same label and group. Each new item
    keeps the face's mouth aspect ratio (MAR, the app's yawn rule) for frame-level relabelling.
    """
    import cv2

    from reference.features import mar

    from .datasets import Item

    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    lmk = Landmarker(landmarker_path)
    taken: dict[tuple[str, int], int] = {}  # cap per (source, label)
    out, missed = [], 0
    try:
        for n, it in enumerate(items):
            if limit_per_label and taken.get((it.source, it.label), 0) >= limit_per_label:
                continue
            bgr = cv2.imread(it.path, cv2.IMREAD_COLOR)
            if bgr is None:
                missed += 1
                continue
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            lm = lmk(rgb)
            if lm is None:
                missed += 1
                continue
            crops = crops_from_landmarks(rgb, lm)
            h, w = rgb.shape[:2]
            face_mar = mar([(float(x) * w, float(y) * h) for x, y in lm])  # pixels: aspect-correct
            keys = ["mouth"] if part == "mouth" else ["eye_left", "eye_right"]
            for k in keys:
                dst = out_dir / f"{it.source}_{n:07d}_{k}_{it.label}.png"
                cv2.imwrite(str(dst), crops[k])
                out.append(Item(str(dst), it.label, it.group, it.source, round(face_mar, 4)))
            taken[(it.source, it.label)] = taken.get((it.source, it.label), 0) + 1
            if (n + 1) % 2000 == 0:
                print(f"  {n + 1}/{len(items)} faces, {missed} without a face")
    finally:
        lmk.close()
    return out, {"faces_in": len(items), "no_face_or_unreadable": missed, "crops_out": len(out)}
