"""Build the train/val/test index for one task from the downloaded Kaggle folders.

    python -m eye_yawn.prepare --task eye  --root data/mrl  --out out/eye_index.json
    python -m eye_yawn.prepare --task yawn --root data/nthu --out out/yawn_index.json \\
        --crop-cache data/crops/mouth --landmarker data/face_landmarker.task --unmatched-negative

Eye: MRL Eye images are already eye crops and are used as they are (resized at load time).
Yawn: NTHU-DDD frames are full faces, so each frame goes through the Face Landmarker and the
mouth crop is cached as a PNG (same geometry as the phone, see crops.py). Splits are by group.
"""

from __future__ import annotations

import argparse
import json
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
    ap.add_argument("--dry-run", action="store_true", help="only print what each folder is labelled")
    args = ap.parse_args()

    overrides = {k: int(v) for k, v in (o.split("=", 1) for o in args.override)}
    items, report = index_folder(args.root, args.task, overrides, 0 if args.unmatched_negative else None)
    print(json.dumps({k: v for k, v in report.items() if k != "folder_labels"}, indent=2))
    print("folder → label (first 40):")
    for f, lab in list(report["folder_labels"].items())[:40]:
        print(f"  {lab!s:>4}  {f or '.'}")
    if args.dry_run:
        return
    if not items:
        raise SystemExit("no labelled images found; check --root, keywords or --override")

    if args.crop_cache:
        from .crops import build_crop_cache, download_landmarker

        part = args.crop_part or ("mouth" if args.task == "yawn" else "eye")
        download_landmarker(args.landmarker)
        items, crop_report = build_crop_cache(
            items, args.crop_cache, part, args.landmarker, args.limit_per_label
        )
        report["crops"] = crop_report
        print("crops:", crop_report)

    splits = split_by_group(items)
    index = {k: [asdict(i) for i in v] for k, v in splits.items()}
    index["source"] = report
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(index) + "\n")
    for k in ("train", "val", "test"):
        pos = sum(i.label for i in splits[k])
        print(f"{k}: {len(splits[k])} images ({pos} positive), {len({i.group for i in splits[k]})} groups")


if __name__ == "__main__":
    main()
