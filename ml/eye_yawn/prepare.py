"""Build the train/val/test index for one task from the downloaded Kaggle folders.

    python -m eye_yawn.prepare --task eye  --root data/mrl  --out out/eye_index.json
    python -m eye_yawn.prepare --task yawn --root data/nthu --out out/yawn_index.json \\
        --crop-cache data/crops/mouth --landmarker data/face_landmarker.task --unmatched-negative

Eye: MRL Eye images are already eye crops and are used as they are (resized at load time).
Yawn: NTHU-DDD frames are full faces, so each frame goes through the Face Landmarker and the
mouth crop is cached as a PNG (same geometry as the phone, see crops.py). ``--relabel-mar`` turns
NTHU's video-level labels into frame-level ones; ``--extra-root`` adds frame-labelled images for
training only. Splits are by group (person), sized by image count.
"""

from __future__ import annotations

import argparse
import json
import random
from dataclasses import asdict
from pathlib import Path

from .datasets import index_folder, split_by_group


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--task", choices=["eye", "yawn"], required=True)
    ap.add_argument("--root", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--crop-cache", type=Path, help="write landmark crops here (needed for face images)")
    ap.add_argument("--landmarker", type=Path, default=Path("data/face_landmarker.task"))
    ap.add_argument("--crop-part", choices=["eye", "mouth"], help="default: mouth for yawn, eye for eye")
    ap.add_argument("--limit-per-label", type=int, help="cap faces per label when cropping (quick runs)")
    ap.add_argument(
        "--unmatched-negative",
        action="store_true",
        help="label folders that match no keyword as negatives (NTHU-DDD non-yawn classes)",
    )
    ap.add_argument(
        "--override",
        action="append",
        default=[],
        metavar="FOLDER=LABEL",
        help="force a folder's label, e.g. --override Drowsy=1",
    )
    ap.add_argument(
        "--extra-root",
        type=Path,
        help="extra frame-labelled images (e.g. Kaggle drowsiness-dataset yawn/no_yawn): training only",
    )
    ap.add_argument(
        "--relabel-mar",
        action="store_true",
        help="yawn: turn video-level labels into frame-level ones with the mouth aspect ratio",
    )
    ap.add_argument("--dry-run", action="store_true", help="only print what each folder is labelled")
    args = ap.parse_args()

    overrides = {k: int(v) for k, v in (o.split("=", 1) for o in args.override)}
    items, report = index_folder(args.root, args.task, overrides, 0 if args.unmatched_negative else None)
    print(json.dumps({k: v for k, v in report.items() if k != "folder_labels"}, indent=2))
    print("folder → label (first 40):")
    for f, lab in list(report["folder_labels"].items())[:40]:
        print(f"  {lab!s:>4}  {f or '.'}")
    if args.extra_root:
        extra, extra_report = index_folder(args.extra_root, args.task, overrides, None, source="extra")
        print(f"extra (training only): {extra_report['n_items']} images, labels {extra_report['labels']}")
        for f, lab in list(extra_report["folder_labels"].items())[:20]:
            print(f"  {lab!s:>4}  extra/{f or '.'}")
        report["extra"] = {k: v for k, v in extra_report.items() if k != "group_rule"}
        items = items + extra
    if args.dry_run:
        return
    if not items:
        raise SystemExit("no labelled images found; check --root, keywords or --override")

    if args.crop_cache:
        from .crops import build_crop_cache, download_landmarker

        part = args.crop_part or ("mouth" if args.task == "yawn" else "eye")
        download_landmarker(args.landmarker)
        # --limit-per-label keeps the first N faces it sees: shuffle (fixed seed) so the cap samples
        # every subject instead of the first few in folder order.
        random.Random(42).shuffle(items)
        items, crop_report = build_crop_cache(
            items, args.crop_cache, part, args.landmarker, args.limit_per_label
        )
        report["crops"] = crop_report
        print("crops:", crop_report)

    if args.relabel_mar:
        from .datasets import relabel_by_mar

        items, relabel_report = relabel_by_mar(items)
        report["relabel_mar"] = relabel_report
        print(
            "frame-level relabelling:", {k: v for k, v in relabel_report.items() if k != "cutoffs_per_group"}
        )
        print("  per-person MAR cut-offs [closed, yawn]:", relabel_report["cutoffs_per_group"])

    n_groups = len({i.group for i in items if i.source == "main"})
    if n_groups < 10:
        print(
            f"WARNING: only {n_groups} groups (people or videos). Test metrics on so few people are "
            "unreliable; treat the model as experimental."
        )
    splits = split_by_group(items)
    index = {k: [asdict(i) for i in v] for k, v in splits.items()}
    index["all"] = [asdict(i) for i in items]  # for leave-one-group-out training (train.py --loso)
    index["source"] = report
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(index) + "\n")
    for k in ("train", "val", "test"):
        pos = sum(i.label for i in splits[k])
        people = len({i.group for i in splits[k] if i.source == "main"})
        print(f"{k}: {len(splits[k])} images ({pos} positive), {people} people/groups")


if __name__ == "__main__":
    main()
