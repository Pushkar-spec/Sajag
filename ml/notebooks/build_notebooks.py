"""Generates the Colab notebooks from plain Python so they stay reviewable in diffs.

python ml/notebooks/build_notebooks.py
"""

from __future__ import annotations

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = "https://github.com/Pushkar-spec/Sajag.git"


def md(text: str) -> dict:
    return {"cell_type": "markdown", "metadata": {}, "source": text.strip("\n").splitlines(keepends=True)}


def code(text: str) -> dict:
    return {
        "cell_type": "code",
        "execution_count": None,
        "metadata": {},
        "outputs": [],
        "source": text.strip("\n").splitlines(keepends=True),
    }


def notebook(cells: list[dict]) -> dict:
    return {
        "cells": cells,
        "metadata": {
            "accelerator": "GPU",
            "colab": {"provenance": [], "gpuType": "T4"},
            "kernelspec": {"display_name": "Python 3", "name": "python3"},
            "language_info": {"name": "python"},
        },
        "nbformat": 4,
        "nbformat_minor": 0,
    }


SETUP = f'''
# ---- Settings -------------------------------------------------------------
REPO_URL = "{REPO}"
BRANCH = "main"
SAVE_TO_DRIVE = False    # Colab only: also copy the results to Google Drive (survives disconnects)
# ---------------------------------------------------------------------------
import os, subprocess, sys
# Runs on Google Colab or on Kaggle Notebooks (free GPU, datasets attached as inputs).
ON_KAGGLE = os.path.isdir("/kaggle/input")
BASE = "/kaggle/working" if ON_KAGGLE else "/content"         # the results zip is written here
REPO_DIR = "/tmp/Sajag" if ON_KAGGLE else "/content/Sajag"    # on Kaggle, kept out of the saved output
DATA = "/tmp/sajag_data" if ON_KAGGLE else "/content/data"    # datasets and crops, never saved
os.makedirs(DATA, exist_ok=True)
if not os.path.exists(REPO_DIR):
    subprocess.run(["git", "clone", "--depth", "1", "-b", BRANCH, REPO_URL, REPO_DIR], check=True)
else:
    subprocess.run(["git", "-C", REPO_DIR, "pull", "--ff-only"], check=False)
os.chdir(f"{{REPO_DIR}}/ml")
sys.path.insert(0, f"{{REPO_DIR}}/ml")
print("Kaggle" if ON_KAGGLE else "Colab", "|", subprocess.run(["git", "log", "--oneline", "-1"], capture_output=True, text=True).stdout)
'''

INSTALL = """
# TF.js converter without its heavy extras (JAX, TF-DF), which would replace the installed TensorFlow.
import tensorflow as tf, importlib.util
tf_minor = ".".join(tf.__version__.split(".")[:2])
pkgs = ["tensorflowjs==4.22.0"]
if importlib.util.find_spec("tf_keras") is None:
    pkgs.append(f"tf_keras~={tf_minor}.0")
PKGS = " ".join(pkgs)
!pip install -q --no-deps {PKGS}

# Node 18+ runs the exported model for the export check; fetch a portable copy if it is missing.
def node_major():
    try:
        out = subprocess.run(["node", "--version"], capture_output=True, text=True).stdout
        return int(out.strip().lstrip("v").split(".")[0])
    except Exception:
        return 0
if node_major() < 18:
    !curl -fsSL https://nodejs.org/dist/v20.18.1/node-v20.18.1-linux-x64.tar.xz | tar -xJ -C /tmp
    os.environ["PATH"] = "/tmp/node-v20.18.1-linux-x64/bin:" + os.environ["PATH"]
!npm install --silent --prefix {REPO_DIR}/ml/export
print("TensorFlow", tf.__version__, "| node", node_major(), "| GPU:", tf.config.list_physical_devices("GPU")
      or "none (Colab: Runtime > Change runtime type > T4 GPU; Kaggle: Settings > Accelerator > GPU T4 x2)")
"""

KAGGLE = """
if ON_KAGGLE:
    print("Running on Kaggle: datasets come from the notebook's inputs, no token needed.")
else:
    # Your Kaggle token stays in this temporary Colab machine only (never in the repo or Drive).
    # Kaggle > Settings > API gives either a new API token ("KGAT_...") or a legacy kaggle.json.
    # Option A (recommended): Colab secrets (key icon, left bar), with "Notebook access" switched ON:
    #     new token:    KAGGLE_API_TOKEN = KGAT_...
    #     legacy key:   KAGGLE_USERNAME + KAGGLE_KEY
    # Option B: if no secret is readable you are asked to upload kaggle.json (or a .txt file with the token).
    import json, os, pathlib, subprocess
    subprocess.run(["pip", "install", "-q", "-U", "kaggle"], check=True)  # new tokens need a recent kaggle CLI
    home = pathlib.Path.home() / ".kaggle"
    home.mkdir(exist_ok=True)

    def save(username=None, key=None):
        key = (key or "").strip()
        if key.startswith("KGAT_"):  # new-style API token
            f = home / "access_token"
            f.write_text(key)
        else:  # legacy username + key
            f = home / "kaggle.json"
            f.write_text(json.dumps({"username": username, "key": key}))
        f.chmod(0o600)
        return f

    secrets = {}
    try:
        from google.colab import userdata
        for name in ("KAGGLE_API_TOKEN", "KAGGLE_USERNAME", "KAGGLE_KEY"):
            try:
                secrets[name] = userdata.get(name)
            except Exception as e:  # missing secret, or "Notebook access" is off
                print(f"secret {name}: not readable ({type(e).__name__})")
    except ImportError:
        pass

    if secrets.get("KAGGLE_API_TOKEN"):
        where = save(key=secrets["KAGGLE_API_TOKEN"])
    elif secrets.get("KAGGLE_KEY"):
        where = save(secrets.get("KAGGLE_USERNAME"), secrets["KAGGLE_KEY"])
    elif (home / "access_token").exists() or (home / "kaggle.json").exists():
        where = "existing file in ~/.kaggle"
    else:
        from google.colab import files
        print("No readable secret: upload kaggle.json, or a .txt file containing your KGAT_ token.")
        up = files.upload()
        name, raw = next(iter(up.items()))
        text = raw.decode().strip()
        try:
            tok = json.loads(text)
            where = save(tok.get("username"), tok.get("key") or tok.get("token"))
        except json.JSONDecodeError:
            where = save(key=text)
        for n in up:
            os.remove(n)  # do not leave a copy in /content
    print("token saved:", where)
    check = subprocess.run(
        ["kaggle", "datasets", "files", "akashshingha850/mrl-eye-dataset", "--page-size", "1"],
        capture_output=True, text=True,
    )
    print("Kaggle login OK" if check.returncode == 0 else "Kaggle login FAILED:\\n" + check.stdout + check.stderr)
"""

GET_DATA = '''
def find_input(slug):
    """Folder of a dataset attached to this Kaggle notebook (Add Input), if any."""
    for dirpath, dirnames, _ in os.walk("/kaggle/input"):
        if os.path.basename(dirpath) == slug:
            return dirpath
        if dirpath.count(os.sep) > 6:
            dirnames[:] = []
    return None


def get_datasets(datasets):
    """Kaggle: link attached inputs (or fetch with kagglehub). Colab: download with the kaggle CLI."""
    for name, ref in datasets.items():
        dest = f"{DATA}/{name}"
        if os.path.exists(dest):
            print(f"{name}: already at {dest}")
            continue
        src = find_input(ref.split("/")[1]) if ON_KAGGLE else None
        if ON_KAGGLE and src is None:
            import kagglehub  # not attached as an input: download it (needs Settings > Internet on)
            src = kagglehub.dataset_download(ref)
        if src:
            os.symlink(src, dest)
            print(f"{name}: {ref} -> {src}")
        else:
            subprocess.run(["kaggle", "datasets", "download", "-d", ref, "-p", dest, "--unzip", "-q"], check=True)
            print(f"{name}: downloaded {ref}")
    subprocess.run(f"du -shL {DATA}/*", shell=True)
'''

TREE = '''
def show_tree(root, depth=3):
    """Folders with image counts, so you can check the labels before training."""
    import os
    root = os.path.abspath(root)
    for dirpath, dirnames, filenames in sorted(os.walk(root)):
        level = dirpath[len(root):].count(os.sep)
        if level > depth:
            continue
        imgs = sum(f.lower().endswith((".png", ".jpg", ".jpeg", ".bmp")) for f in filenames)
        other = [f for f in filenames if not f.lower().endswith((".png", ".jpg", ".jpeg", ".bmp"))][:3]
        print("  " * level + os.path.basename(dirpath) + "/", f"({imgs} images)" if imgs else "", other or "")
        dirnames.sort()
'''

SAVE = """
import shutil, time
stamp = time.strftime("%Y%m%d-%H%M")
bundle = f"{BASE}/sajag_{{name}}_{{stamp}}"
shutil.make_archive(bundle, "zip", f"{REPO_DIR}/ml/out")
print("bundle:", bundle + ".zip")
if ON_KAGGLE:
    print("Kaggle: download it from the Output panel on the right, or from the saved version's Output tab.")
else:
    if SAVE_TO_DRIVE:
        from google.colab import drive
        drive.mount("/content/drive")
        os.makedirs("/content/drive/MyDrive/sajag", exist_ok=True)
        shutil.copy(bundle + ".zip", "/content/drive/MyDrive/sajag/")
        print("copied to Drive: MyDrive/sajag/")
    from google.colab import files
    files.download(bundle + ".zip")
"""


def eye_yawn() -> dict:
    return notebook(
        [
            md("""
# Sajag · Eye-state and yawn models (MobileNetV2 → TF.js)

Trains the two camera models from `docs/MODELS_AND_TRAINING.md` §2 on a free Colab GPU and
exports them for the phone:

| Model | Data | Input | Output |
| :-- | :-- | :-- | :-- |
| `eye_state` | MRL Eye (Kaggle mirror) | 64×64 eye crop | `p_closed` |
| `yawn` | NTHU-DDD multi-class + Kaggle drowsiness-dataset (training only) | 96×96 mouth crop | `p_yawn` |

**Runs on Google Colab or on Kaggle Notebooks** (the same notebook detects where it is).

- **Colab:** Runtime → Change runtime type → **T4 GPU**, then Runtime → Run all, and answer the
  Kaggle token prompt.
- **Kaggle** (free GPU, about 30 h a week; good when Colab's GPU quota is used up): your Kaggle
  account must be phone-verified. Create → New Notebook → File → Import Notebook → upload this
  `.ipynb`. In the right panel: Session options → Accelerator **GPU T4 x2**, **Internet on**, and
  Add Input → add `akashshingha850/mrl-eye-dataset`, `samymesbah/nthu-dataset-ddd-multi-class` and
  `dheerajperumandla/drowsiness-dataset` (if one is missing the notebook downloads it). No token
  needed. Then **Save Version → Save & Run All (Commit)**: it runs in the background, even with
  the browser closed, and the results zip appears in that version's **Output** tab.

A full run takes roughly 1.5 to 2 hours; set `QUICK = True` below for a 15-minute rehearsal on a
slice of the data.

**Version 2 (after the first run on 5 Dec: eye 86 %, yawn at chance).**
- Eye: wider MobileNetV2 (α 0.75, about 2.8 MB), 80 layers fine-tuned with a cosine learning
  rate, threshold chosen so at most 5 % of open eyes are called closed, and a simulation of the
  app's personal 10 s calibration. Results are shown per test person.
- Yawn: NTHU labels whole videos, so frames are relabelled with the mouth aspect ratio (only
  wide-open frames of yawning videos count as yawns; closed-mouth ones become "no yawn"), a small
  frame-labelled Kaggle set is added for training only, and the model is tested
  leave-one-person-out over all NTHU people.

**What you get:** a zip with `models/eye_state/`, `models/yawn/`, `models/manifest.json`,
`models/crop_spec.json` and the training reports. The `models/` folder goes into
`app/public/models/`. The app keeps working with its rules if no model is present.

**Data credits and terms.** NTHU-DDD was created by the Computer Vision Lab, National Tsing Hua
University (Weng, Lai and Lai, *Driver Drowsiness Detection via a Hierarchical Temporal Deep
Belief Network*, ACCV 2016 workshops) and is for non-commercial research use; please cite it.
MRL Eye was created by the Media Research Lab, VŠB Technical University of Ostrava (Fusek, 2018).
The extra yawn images come from the Kaggle dataset `dheerajperumandla/drowsiness-dataset`; check
its licence on Kaggle. It is used for training only and never redistributed.
Datasets are downloaded into this temporary machine only and must never be committed.
"""),
            md("## 1 · Get the code"),
            code(SETUP),
            code(INSTALL),
            md("## 2 · Download the datasets from Kaggle"),
            code(KAGGLE),
            code(
                """
QUICK = False  # True: small slices for a fast rehearsal
"""
                + GET_DATA
                + """
get_datasets({
    "mrl": "akashshingha850/mrl-eye-dataset",
    "nthu": "samymesbah/nthu-dataset-ddd-multi-class",
    "yawn_extra": "dheerajperumandla/drowsiness-dataset",
})
"""
            ),
            code(
                TREE
                + """
print("MRL Eye:"); show_tree(f"{DATA}/mrl")
print("\\nNTHU-DDD:"); show_tree(f"{DATA}/nthu")
print("\\nExtra yawn images:"); show_tree(f"{DATA}/yawn_extra")
"""
            ),
            md("""
## 3 · Eye-state model (MRL Eye)

MRL file names carry the subject and the eye state, so labels and the **by-subject** split come
from the names. The dry run prints the result first: check that both labels have thousands of
images and that the group rule is `mrl_subject`.

The training printout ends with three lines to read: plain test accuracy, accuracy **with
personal calibration** (what the app would see after its 10 s calibration), and whether the
95 % target is met. `report.json` also lists every test person separately.
"""),
            code("""
!python -m eye_yawn.prepare --task eye --root {DATA}/mrl --out out/eye_index.json --dry-run
"""),
            code("""
!python -m eye_yawn.prepare --task eye --root {DATA}/mrl --out out/eye_index.json
if QUICK:
    import json, random
    idx = json.load(open("out/eye_index.json")); random.seed(0)
    for k in ("train", "val", "test"):
        idx[k] = random.sample(idx[k], min(len(idx[k]), 3000))
    json.dump(idx, open("out/eye_index.json", "w"))
"""),
            code("""
EYE_EPOCHS = "--epochs-head 1 --epochs-fine 1" if QUICK else "--epochs-head 4 --epochs-fine 15"
!python -m eye_yawn.train --task eye --index out/eye_index.json --out out/eye_state {EYE_EPOCHS} \\
    --alpha 0.75 --unfreeze 80 --fine-lr 5e-5 --max-fpr 0.05 --calib-n 30
"""),
            md("""
## 4 · Yawn model (NTHU-DDD)

NTHU frames are whole faces. Each frame goes through the same MediaPipe Face Landmarker the phone
uses, and the mouth crop is cached together with the frame's mouth aspect ratio (MAR). The dry
run shows which folder became **1 = yawning**: every folder whose name contains "yawn" (but not
"no yawn"). All other classes are negatives. The extra set's `yawn` / `no_yawn` folders are listed
too (its `Open` / `Closed` eye folders are ignored). If a folder is labelled wrongly, add
`--override FolderName=0` (or `=1`) to both commands.

`--relabel-mar` then keeps, per person, only the yawning-video frames whose mouth is open wider
than 95 % of that person's normal frames as yawns, turns closed-mouth frames of yawning videos
into "no yawn", and drops the frames in between. Check the printed counts: there should be
at least a few hundred yawn frames.

If **no folder is labelled 1**, this Kaggle copy has no yawning class: stop here, keep the
eye model, and the app keeps using its mouth-opening rule for yawns.
"""),
            code("""
!pip install -q mediapipe
import ctypes.util
if ctypes.util.find_library("EGL") is None:  # MediaPipe needs libEGL; Colab has it, other images may not
    os.system("apt-get -qq update > /dev/null && apt-get -qq install -y libegl1 libgles2 > /dev/null")
import mediapipe; print("mediapipe", mediapipe.__version__)
# If pip asks you to restart the session: Runtime > Restart session, then run all cells again.
"""),
            code("""
!python -m eye_yawn.prepare --task yawn --root {DATA}/nthu --out out/yawn_index.json --unmatched-negative \\
    --extra-root {DATA}/yawn_extra --dry-run
"""),
            code("""
LIMIT = 1500 if QUICK else 15000   # faces per label to crop (about 10 ms each)
!python -m eye_yawn.prepare --task yawn --root {DATA}/nthu --out out/yawn_index.json \\
    --unmatched-negative --extra-root {DATA}/yawn_extra --relabel-mar \\
    --crop-cache {DATA}/crops/mouth --landmarker {DATA}/face_landmarker.task --limit-per-label {LIMIT}
"""),
            code("""
# Leave-one-person-out: one model per NTHU person (trained on the others + extra images), then a
# final model for export. About 8 minutes per person on a T4.
YAWN_EPOCHS = "--epochs-head 1 --epochs-fine 1" if QUICK else "--epochs-head 3 --epochs-fine 8"
!python -m eye_yawn.train --task yawn --index out/yawn_index.json --out out/yawn --loso {YAWN_EPOCHS} \\
    --alpha 0.35 --unfreeze 60 --fine-lr 5e-5
"""),
            md("""
## 5 · Export for the phone and verify

Converts each model to TF.js with uint8 weights, runs the **converted** model in Node on held-out
crops and compares it with the float model. If quantisation moves accuracy by more than 1 point,
changes more than 2 % of decisions or shifts any score by more than 0.15, it re-exports as
float16 automatically. Also checks size (≤ 5 MB) and writes golden fixtures.
"""),
            code("""
!python -m export.package --kind eye  --run out/eye_state --dest out/models --dataset "MRL Eye (Kaggle akashshingha850)"
!python -m export.package --kind yawn --run out/yawn      --dest out/models --dataset "NTHU-DDD multi-class (Kaggle samymesbah)"
"""),
            code("""
import json
for name in ("eye_state", "yawn"):
    try:
        r = json.load(open(f"out/{name}/report.json"))
    except FileNotFoundError:
        continue
    m = json.load(open("out/models/manifest.json"))["models"].get(name, {})
    t, c = r["test"], r.get("calibrated")
    print(f"\\n{name}: test acc {t['accuracy']:.3f}  F1 {t['f1']:.3f}  AUC {t['auc']}  "
          f"false alarms {t['false_positive_rate']}  recall {t['recall']}  threshold {r['threshold']}")
    if c:
        print(f"  with personal calibration: acc {c['accuracy']:.3f}  F1 {c['f1']:.3f}  "
              f"false alarms {c['false_positive_rate']}  recall {c['recall']}")
    for person, g in t.get("per_group", {}).items():
        print(f"  {person:12s} n={g['n']:5d}  acc {g['accuracy']}  false alarms {g['false_positive_rate']}  recall {g['recall']}")
    print("  meets target:", r["meets_target"], r["target"],
          "| export", m.get("export_checks", {}).get("quantization"),
          f"{m.get('export_checks', {}).get('size_bytes', 0) / 1e6:.2f} MB")
print("Targets (goals, not promises): eye accuracy ≥ 0.95, yawn F1 ≥ 0.85 on held-out subjects.")
"""),
            md(
                "## 6 · Download the results\nSend the zip to the team (or upload it to the project). It holds no dataset images."
            ),
            code(
                SAVE.replace("{{name}}", "eye_yawn")
                .replace("{{stamp}}", "{stamp}")
                .replace("{{", "{")
                .replace("}}", "}")
            ),
        ]
    )


def driving() -> dict:
    return notebook(
        [
            md("""
# Sajag · Driving-event 1D-CNN (phone IMU → TF.js)

Trains the 5-class manoeuvre model from `docs/MODELS_AND_TRAINING.md` §3
(`normal, harsh_brake, rapid_accel, sharp_turn, swerve`) on 2-second, 50 Hz windows in the car's
frame, compares it with the app's rules on the same windows, and exports it for the phone.
Runs fine on CPU in about 5 minutes; a GPU is not needed.

**Data.** Ferreira et al. *driverBehaviorDataset* (public, GitHub) is downloaded automatically.
The Mendeley *Driver Behavior Detection Using Smartphone* dataset (collected in India) is optional:
download its zip from data.mendeley.com/datasets/9vr83n7z5j in your browser and upload it in
step 3. Its column names could not be checked in advance, so step 3 prints the header and you
confirm the mapping. Datasets stay in this temporary machine and are never committed.
"""),
            md("## 1 · Get the code"),
            code(SETUP),
            code(INSTALL),
            md("## 2 · Ferreira trips"),
            code("""
!git clone --depth 1 https://github.com/jair-jr/driverBehaviorDataset.git {DATA}/ferreira 2>/dev/null || echo "already downloaded"
!ls {DATA}/ferreira/data
"""),
            md("""
## 3 · Optional: Mendeley (India) recordings

Skip this section to train on Ferreira only. Otherwise upload the Mendeley zip, look at the
printed header, and edit `PHONE_CONFIG` so the column names and label names match. Labels you do
not list are ignored. The phone must have stayed fixed in the car during each recording.
"""),
            code("""
USE_MENDELEY = False
MENDELEY_DIR = f"{DATA}/mendeley"  # Kaggle: add the zip as a private dataset input and point this at it
if USE_MENDELEY:
    import zipfile, glob, pandas as pd
    if not ON_KAGGLE:
        from google.colab import files
        up = files.upload()
        for name in up:
            zipfile.ZipFile(name).extractall(MENDELEY_DIR)
    csvs = sorted(glob.glob(f"{MENDELEY_DIR}/**/*.csv", recursive=True))
    print(len(csvs), "CSV files, e.g.", csvs[:3])
    df = pd.read_csv(csvs[0]); print(df.head()); print(df.columns.tolist())
    for c in df.columns:
        if df[c].dtype == object or df[c].nunique() < 12:
            print(c, "→", df[c].unique()[:12])
"""),
            code("""
PHONE_CONFIG = {
    "time_col": "timestamp", "time_unit": "ms",
    "acc_cols": ["accX", "accY", "accZ"], "acc_unit": "ms2", "acc_includes_gravity": True,
    "gyro_cols": ["gyroX", "gyroY", "gyroZ"], "gyro_unit": "rad_s",
    "label_col": "label",
    "label_map": {"normal": "normal", "sudden_braking": "harsh_brake", "sudden_acceleration": "rapid_accel",
                  "sharp_turn": "sharp_turn", "swerve": "swerve"},
    "trip_col": None,
}
EXTRA = ""
if USE_MENDELEY:
    import json
    json.dump(PHONE_CONFIG, open("out_phone_config.json", "w"))
    EXTRA = "--phone-config out_phone_config.json --phone-csv " + " ".join(csvs)
"""),
            md("""
## 4 · Train and evaluate

Leave-one-trip-out: each trip is scored by a model that never saw it. The printout compares the
model with the app's rules on the same windows. Target macro-F1 ≥ 0.80 (a goal, not a promise).
"""),
            code("""
!python -m driving_events.train --ferreira {DATA}/ferreira/data --out out/driving_events {EXTRA}
"""),
            code("""
import json
r = json.load(open("out/driving_events/report.json"))
print("pooled macro-F1  model:", r["model_oof"]["macro_f1"], " rules:", r["rules_oof"]["macro_f1"])
print("per class (model):", r["model_oof"]["per_class_f1"])
print("per class (rules):", r["rules_oof"]["per_class_f1"])
print("confusion (rows = truth, cols = predicted):", r["model_oof"]["labels"])
for row in r["model_oof"]["confusion_matrix"]:
    print("  ", row)
"""),
            md("## 5 · Export for the phone and verify"),
            code("""
!python -m export.package --kind drive --run out/driving_events --dest out/models --dataset "Ferreira driverBehaviorDataset"
"""),
            md("## 6 · Download the results"),
            code(
                SAVE.replace("{{name}}", "driving")
                .replace("{{stamp}}", "{stamp}")
                .replace("{{", "{")
                .replace("}}", "}")
            ),
        ]
    )


def main() -> None:
    for name, nb in (("01_eye_yawn_colab.ipynb", eye_yawn()), ("02_driving_events_colab.ipynb", driving())):
        (HERE / name).write_text(json.dumps(nb, indent=1, ensure_ascii=False) + "\n")
        print("wrote", HERE / name)


if __name__ == "__main__":
    main()
