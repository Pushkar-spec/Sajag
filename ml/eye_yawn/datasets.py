"""Index the two Kaggle datasets into ``(path, label, group)`` rows and split them by group.

The Kaggle mirrors could not be opened from the build environment, so nothing here assumes an
exact folder layout. Labels come from (in order):

1. **MRL Eye filenames** ``s0001_00001_0_0_0_0_0_01.png`` =
   subject, image, gender, glasses, *eye state (0 closed, 1 open)*, reflections, lighting, sensor.
   The subject id becomes the split group, so no person appears in two splits.
2. **Folder names**, matched by keyword (``KEYWORDS``). The notebook prints every folder and the
   label it got, so a wrong match is visible before training; pass ``overrides`` to fix one.

Groups (to keep near-identical video frames out of different splits) come from the MRL subject,
an NTHU-style subject number in the path, or failing that the file name with its trailing frame
number removed. ``index_report`` records which rule was used so the model card can say so.
"""

from __future__ import annotations

import hashlib
import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

IMAGE_EXT = {".png", ".jpg", ".jpeg", ".bmp"}
MRL_RE = re.compile(r"^s(\d{4})_(\d+)_(\d)_(\d)_(\d)_(\d)_(\d)_(\d+)$")

# Order matters: negative forms are checked before positive ones ("no_yawn" before "yawn").
KEYWORDS = {
    "eye": [
        (("notdrowsy", "non_drowsy", "nondrowsy", "not_drowsy", "nonsleepy", "non_sleepy"), 0),
        (("closed", "close", "sleepy", "drowsy", "shut"), 1),
        (("open", "awake", "alert"), 0),
    ],
    "yawn": [
        (("no_yawn", "noyawn", "no-yawn", "not_yawn", "notyawn", "non_yawn", "nonyawn", "no yawn"), 0),
        (("yawn",), 1),
        (("normal", "talk", "notdrowsy", "nonsleepy", "non_sleepy", "alert", "awake"), 0),
    ],
}
SPLIT_DIRS = {"train", "training", "val", "valid", "validation", "test", "testing"}


@dataclass(frozen=True)
class Item:
    path: str
    label: int  # eye: 1 = closed; yawn: 1 = yawning
    group: str


def folder_label(parts: tuple[str, ...], task: str, overrides: dict[str, int] | None = None) -> int | None:
    """Label from the nearest folder name that matches a keyword (deepest folder wins)."""
    for part in reversed(parts):
        key = part.lower()
        if overrides and part in overrides:
            return overrides[part]
        if key in SPLIT_DIRS:
            continue
        norm = key.replace(" ", "_")
        # "notdrowsy" contains "drowsy": test the whole rule list, negatives first.
        for words, label in KEYWORDS[task]:
            if any(w in norm for w in words):
                return label
    return None


def _group_for(path: Path, root: Path) -> tuple[str, str]:
    m = MRL_RE.match(path.stem)
    if m:
        return f"mrl_s{m.group(1)}", "mrl_subject"
    rel = path.relative_to(root).as_posix()
    m = re.search(r"(?:^|[/_\-])(?:subject|sub|s)?(0\d{2})(?:[/_\-]|$)", rel, re.I)
    if m:
        return f"subj_{m.group(1)}", "subject_number"
    stem = re.sub(r"[_\-\s]*\(?\d+\)?$", "", path.stem)  # frame_00123 → frame
    return f"seq_{path.parent.name}/{stem}", "sequence_prefix"


def index_folder(
    root: Path, task: str, overrides: dict[str, int] | None = None, unmatched_label: int | None = None
) -> tuple[list[Item], dict]:
    """Walk ``root`` and label every image for ``task`` ("eye" or "yawn").

    ``unmatched_label`` labels images whose folders match no keyword (for the yawn task on
    NTHU-DDD, every non-yawning class is a negative: pass 0). ``None`` skips them.
    """
    root = Path(root)
    items: list[Item] = []
    unlabeled: Counter[str] = Counter()
    folder_labels: dict[str, int | None] = {}
    group_rules: Counter[str] = Counter()
    for p in sorted(root.rglob("*")):
        if p.suffix.lower() not in IMAGE_EXT or not p.is_file():
            continue
        label = None
        m = MRL_RE.match(p.stem)
        if task == "eye" and m:
            label = 1 - int(m.group(5))  # filename: 1 = open → our 1 = closed
        if label is None:
            rel_parts = p.relative_to(root).parts[:-1]
            label = folder_label(rel_parts, task, overrides)
            if label is None:
                label = unmatched_label
            folder_labels["/".join(rel_parts)] = label
        if label is None:
            unlabeled[p.parent.relative_to(root).as_posix()] += 1
            continue
        group, rule = _group_for(p, root)
        group_rules[rule] += 1
        items.append(Item(str(p), label, group))
    report = {
        "root": str(root),
        "task": task,
        "n_items": len(items),
        "labels": dict(Counter(i.label for i in items)),
        "n_groups": len({i.group for i in items}),
        "group_rule": dict(group_rules),
        "folder_labels": folder_labels,
        "unlabeled_folders": dict(unlabeled),
    }
    return items, report


def split_by_group(
    items: list[Item], fractions: tuple[float, float, float] = (0.70, 0.15, 0.15), salt: str = "sajag"
) -> dict[str, list[Item]]:
    """Deterministic group split: the same group always lands in the same split."""
    out: dict[str, list[Item]] = {"train": [], "val": [], "test": []}
    groups = sorted({i.group for i in items})
    if len(groups) < 3:
        raise ValueError(f"need at least 3 groups to split, got {len(groups)}")

    def bucket(g: str) -> str:
        h = int(hashlib.sha1(f"{salt}:{g}".encode()).hexdigest()[:8], 16) / 0xFFFFFFFF
        return "train" if h < fractions[0] else "val" if h < fractions[0] + fractions[1] else "test"

    where = {g: bucket(g) for g in groups}
    for split in ("val", "test"):  # tiny datasets: make sure no split is empty
        if split not in where.values():
            where[
                sorted(groups, key=lambda g: hashlib.sha1(g.encode()).hexdigest())[0 if split == "val" else 1]
            ] = split
    for i in items:
        out[where[i.group]].append(i)
    return out
