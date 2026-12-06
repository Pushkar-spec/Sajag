# Sajag ML (Workstream A)

Models are an **upgrade**: the app's rules work with no model present, and every model has a
rules fallback (`docs/SCORING_AND_ALERTS.md`). Training follows `docs/MODELS_AND_TRAINING.md`.

| Model | Folder | Data | Status |
| :-- | :-- | :-- | :-- |
| Eye-state MobileNetV2 (`p_closed`) | `eye_yawn/` | MRL Eye (Kaggle) | Run 1: 86 % (target 95 %), not shipped; run 2 (notebook 01 v2) pending |
| Yawn MobileNetV2 (`p_yawn`) | `eye_yawn/` | NTHU-DDD multi-class + Kaggle drowsiness-dataset | Run 1 failed (chance), not shipped; run 2 with frame-level relabelling pending |
| Driving events 1D-CNN (5 classes) | `driving_events/` | Ferreira et al. (+ optional Mendeley) | **Trained**, exported to `artifacts/models/driving_events/` |

Datasets are never committed (`ml/data/`, `ml/out/` and `kaggle.json` are git-ignored).

## Run the training in Google Colab (step by step)

You need a Google account and, for notebook 01, a Kaggle account.

1. **Kaggle token (once).** kaggle.com → your picture → Settings → API → generate a token.
   New accounts get an API token that starts with `KGAT_`; older ones get a `kaggle.json`
   (username + key). Either works. Keep it private; never commit or share it.
2. **Open the notebook in Colab.** Go to colab.research.google.com → *File → Open notebook →
   GitHub*, paste `https://github.com/Pushkar-spec/Sajag`, pick branch `main`, and open
   `ml/notebooks/01_eye_yawn_colab.ipynb` (camera models) or
   `ml/notebooks/02_driving_events_colab.ipynb` (motion model).
3. **GPU (notebook 01 only).** *Runtime → Change runtime type → T4 GPU → Save.*
4. **Token, the safe way.** Click the key icon in Colab's left bar, add the secret, and switch
   **Notebook access** on for it:
   - `KGAT_` token: one secret, `KAGGLE_API_TOKEN` = the token.
   - legacy `kaggle.json`: `KAGGLE_USERNAME` and `KAGGLE_KEY`.

   If no secret is readable, the cell says why and asks you to upload `kaggle.json` (or a `.txt`
   file holding the `KGAT_` token). The token is written only to the temporary Colab machine, the
   uploaded copy is deleted, and the cell ends with "Kaggle login OK" or the error.
5. **Rehearse, then run.** Set `QUICK = True` in the download cell for a ~10-minute dry run, then
   set it back to `False` and use *Runtime → Run all*. A full run of notebook 01 takes about
   1 to 1.5 hours on a T4; notebook 02 takes about 5 minutes on CPU.
6. **Check the dry-run printouts.** Before training, the notebook prints every dataset folder and
   the label it was given. For the yawn model, exactly the yawning folder(s) must show `1`. Fix
   a wrong one with `--override FolderName=0` (or `=1`) on both `prepare` lines.
7. **Results.** The last cell downloads `sajag_<model>_<date>.zip` (and copies it to Google Drive
   if `SAVE_TO_DRIVE = True`). It contains `models/` (TF.js files, `manifest.json`,
   `crop_spec.json`, `golden.json` per model) and the training reports. It contains no images.
   Share the zip in the project; the `models/` folder goes into `app/public/models/`.

If Colab disconnects, rerun from the top: downloads and crops are redone, which is why
`SAVE_TO_DRIVE` exists. If `pip install mediapipe` asks for a restart, restart the session and
run all cells again.

## Run on Kaggle Notebooks instead (when Colab's GPU quota is used up)

Kaggle gives a free GPU (about 30 hours a week) and mounts the datasets directly, so notebook 01
needs **no token** there. The same `.ipynb` detects Kaggle and adapts.

1. **Verify your phone once.** kaggle.com → your picture → Settings → Phone verification. Kaggle
   only allows GPU and internet for verified accounts.
2. **Create the notebook.** Create → New Notebook → *File → Import Notebook* → upload
   `ml/notebooks/01_eye_yawn_colab.ipynb` (download it from GitHub first: open the file, then
   the download button).
3. **Attach the data.** In the right panel, *Add Input* → search and add
   `akashshingha850/mrl-eye-dataset`, `samymesbah/nthu-dataset-ddd-multi-class` and
   `dheerajperumandla/drowsiness-dataset`. A missing one is downloaded by the notebook instead.
4. **Settings** (right panel, *Session options*): Accelerator → **GPU T4 x2**,
   **Internet → On**.
5. **Rehearse (optional).** Set `QUICK = True` in the download cell and *Run All* in the
   interactive session (about 15 minutes). Check the dry-run printouts (step 6 of the Colab guide).
   Then set `QUICK = False` and stop the session.
6. **Run in the background.** *Save Version* → **Save & Run All (Commit)** → Save. The run keeps
   going with the browser closed (Kaggle allows up to 12 hours; this takes about 1.5 to 2).
7. **Results.** Open the notebook's page → the finished version → **Output** tab → download
   `sajag_eye_yawn_<date>.zip`. Same contents as the Colab zip; share it in the project.

Notebook 02 (driving) needs no GPU and no Kaggle data; it runs as is on either platform.

## Run locally (Linux/macOS, Python 3.11+)

```bash
cd ml
pip install -r requirements-train.txt && pip install --no-deps tensorflowjs==4.22.0 "tf_keras~=2.X.0"
npm install --prefix export            # Node runtime check of the exported models

# Driving events (public data, no account needed)
git clone --depth 1 https://github.com/jair-jr/driverBehaviorDataset.git data/ferreira
python -m driving_events.train --ferreira data/ferreira/data --out out/driving_events
python -m export.package --kind drive --run out/driving_events --dest out/models

# Eye / yawn (after downloading the Kaggle datasets into data/mrl and data/nthu)
python -m eye_yawn.prepare --task eye --root data/mrl --out out/eye_index.json
python -m eye_yawn.train --task eye --index out/eye_index.json --out out/eye_state \
    --alpha 0.75 --unfreeze 80 --fine-lr 5e-5 --epochs-fine 15 --max-fpr 0.05 --calib-n 30
python -m eye_yawn.prepare --task yawn --root data/nthu --out out/yawn_index.json \
    --unmatched-negative --extra-root data/yawn_extra --relabel-mar \
    --crop-cache data/crops/mouth --landmarker data/face_landmarker.task
python -m eye_yawn.train --task yawn --index out/yawn_index.json --out out/yawn --loso \
    --unfreeze 60 --fine-lr 5e-5
python -m export.package --kind eye  --run out/eye_state --dest out/models
python -m export.package --kind yawn --run out/yawn      --dest out/models
```

## What is where

| Path | What |
| :-- | :-- |
| `reference/features.py` | EAR/MAR reference; writes the face fixtures the app tests against |
| `driving_events/preprocess.py` | **Motion contract** for the phone: channels, units, 50 Hz, 2 s windows, vehicle frame, 5 Hz low-pass. Fixtures in `driving_events/fixtures/` |
| `driving_events/ferreira.py` | Ferreira loader: earth-frame data → vehicle frame (heading from gyro + straight-line anchors, sign from physics) |
| `driving_events/generic_csv.py` | Phone-frame CSV adapter (Mendeley, team recordings), driven by a JSON column map |
| `driving_events/train.py` | Leave-one-trip-out training/evaluation vs the app's rules, final model |
| `eye_yawn/datasets.py` | Layout-agnostic Kaggle indexing, subject/sequence-grouped splits |
| `eye_yawn/crops.py` | **Crop contract**: MediaPipe landmarks → 64×64 eye / 96×96 mouth, greyscale ×3 |
| `eye_yawn/prepare.py`, `train.py` | Index + crop cache; two-stage MobileNetV2 (α 0.35) training |
| `export/package.py` | TF.js export, Node check of the converted model, float16 fallback, size check, golden fixtures, manifest |
| `export/to_tflite.py` | Phase 2: TFLite / full-int8 export |
| `notebooks/` | Colab notebooks (generated by `build_notebooks.py`; edit that, then rerun it) |
| `artifacts/models/` | Exported models ready to copy into `app/public/models/` |
| `reports/` | Training reports, `<model>_<date>.json` (metrics, confusion matrices, split, seed) |

## Using a model in the app (for the app workstream)

```ts
const model = await tf.loadGraphModel('/models/driving_events/model.json');
const probs = model.predict(tf.tensor(window, [1, 100, 6])) as tf.Tensor; // classes in manifest.json
```

- Driving: feed the output of the `preprocess.py` contract (port it, test against
  `driving_events/fixtures/preprocess_golden.json`). `DeviceMotionEvent.rotationRate` is
  `(alpha, beta, gamma)` = rates about the phone's `(z, x, y)`: reorder to `(x, y, z)` first.
- Eye / yawn: crop with `crop_spec.json`, feed 0–255 greyscale replicated to 3 channels; compare
  with `threshold` in `manifest.json`. The eye-state model is wired in: crops in
  `app/src/pipeline/face/eyeCrop.ts`, inference in `EyeStateModel.ts` (copied to
  `app/public/models/eye_state/` by `npm install`), fusion in `episodes.ts` `isEyeClosed`.
- Each model folder has `golden.json` (10 inputs → expected outputs, tolerance 1e-3) for vitest.
- Keep the rules as the fallback when a model fails to load or the face confidence is low.

## Credits

- **NTHU-DDD**: Computer Vision Lab, National Tsing Hua University. C.-H. Weng, Y.-H. Lai,
  S.-H. Lai, *Driver Drowsiness Detection via a Hierarchical Temporal Deep Belief Network*,
  ACCV 2016 Workshops. Non-commercial research use. Kaggle mirror: `samymesbah/nthu-dataset-ddd-multi-class`.
- **MRL Eye Dataset**: Media Research Lab, VŠB Technical University of Ostrava (R. Fusek, 2018).
- **Drowsiness dataset** (yawn / no_yawn images, training only): Kaggle
  `dheerajperumandla/drowsiness-dataset`. Check its licence on Kaggle before any redistribution.
  Kaggle mirror: `akashshingha850/mrl-eye-dataset`.
- **driverBehaviorDataset**: J. Ferreira Júnior et al., *Driver behavior profiling: An
  investigation with different smartphone sensors and machine learning*, PLOS ONE 12(4), 2017.
- **MediaPipe Face Landmarker** and **MobileNetV2** (ImageNet weights): Google, Apache 2.0.
