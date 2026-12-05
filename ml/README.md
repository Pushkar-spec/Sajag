# Sajag ML (Workstream A)

`reference/features.py` is the Python reference for EAR and MAR. It generates the shared
fixtures the app's unit tests compare against (tolerance 1e-3):

```bash
python ml/reference/features.py --write-fixtures
```

Model training (MobileNetV2 eye/yawn, 1D-CNN driving events) follows
`../docs/MODELS_AND_TRAINING.md`. Datasets go in `ml/data/` (git-ignored) and are not
available yet; the app ships with the rules-based path, which needs no model.
