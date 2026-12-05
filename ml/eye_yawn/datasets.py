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
    source: str = "main"  # "extra" = extra training-only data (never in val/test)
    mar: float | None = None  # mouth aspect ratio of the face, when it went through the landmarker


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
    root: Path,
    task: str,
    overrides: dict[str, int] | None = None,
    unmatched_label: int | None = None,
    source: str = "main",
) -> tuple[list[Item], dict]:
    """Walk ``root`` and label every image for ``task`` ("eye" or "yawn").

    ``unmatched_label`` labels images whose folders match no keyword (for the yawn task on
    NTHU-DDD, every non-yawning class is a negative: pass 0). ``None`` skips them.
    ``source="extra"`` marks training-only data: it never enters val or test.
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
        if source == "main":
            group, rule = _group_for(p, root)
        else:
            group, rule = f"{source}/{p.relative_to(root).as_posix()}", "training_only"
        group_rules[rule] += 1
        items.append(Item(str(p), label, group, source))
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


def relabel_by_mar(
    items: list[Item], hi_quantile: float = 0.95, lo_quantile: float = 0.5
) -> tuple[list[Item], dict]:
    """Frame-level yawn labels from video-level ones, using the mouth aspect ratio (MAR).

    NTHU-DDD labels whole videos: most frames of a "yawning" video show a closed mouth. Per
    person (group), the MAR of their non-yawning videos sets two cut-offs:

    - yawning-video frame with MAR above the ``hi_quantile`` of that person's normal frames
      (wider open than ~95 % of their talking/neutral frames) → 1 (yawn);
    - yawning-video frame with MAR at or below their median normal MAR → 0 (mouth closed);
    - yawning-video frames in between → dropped (ambiguous: the yawn is starting or ending);
    - every frame of a non-yawning video stays 0, including talking, so the model learns that
      an open mouth while talking is not a yawn.

    Items without a MAR, or from the extra (already frame-labelled) source, are kept as they are.
    A person with fewer than 50 normal frames uses the cut-offs of everyone pooled.
    """
    neg_by_group: dict[str, list[float]] = {}
    for i in items:
        if i.source == "main" and i.mar is not None and i.label == 0:
            neg_by_group.setdefault(i.group, []).append(i.mar)
    pooled = sorted(m for v in neg_by_group.values() for m in v)
    if not pooled:
        raise ValueError("no normal-video frames with a MAR: run the crop step first")

    def q(vals: list[float], frac: float) -> float:
        vals = sorted(vals)
        return vals[min(len(vals) - 1, int(frac * (len(vals) - 1)))]

    cut = {
        g: (q(v, lo_quantile), q(v, hi_quantile))
        if len(v) >= 50
        else (q(pooled, lo_quantile), q(pooled, hi_quantile))
        for g, v in neg_by_group.items()
    }
    default = (q(pooled, lo_quantile), q(pooled, hi_quantile))
    out, stats = [], Counter()
    for i in items:
        if i.source != "main" or i.mar is None or i.label == 0:
            out.append(i)
            stats["kept_as_is"] += 1
            continue
        lo, hi = cut.get(i.group, default)
        if i.mar > hi:
            out.append(i)
            stats["yawn_frames"] += 1
        elif i.mar <= lo:
            out.append(Item(i.path, 0, i.group, i.source, i.mar))
            stats["closed_mouth_frames_relabelled_0"] += 1
        else:
            stats["ambiguous_dropped"] += 1
    report = {
        **stats,
        "cutoffs_per_group": {g: [round(a, 3), round(b, 3)] for g, (a, b) in sorted(cut.items())},
        "rule": f"yawn if MAR > q{hi_quantile:.2f} of the person's normal frames, 0 if <= q{lo_quantile:.2f}",
    }
    return out, report


def split_by_group(
    items: list[Item], fractions: tuple[float, float, float] = (0.70, 0.15, 0.15), salt: str = "sajag"
) -> dict[str, list[Item]]:
    """Deterministic group split, sized by **images**, not by number of groups.

    Groups are put in a fixed pseudo-random order (hash of the group id), then test and val are
    filled until each holds its fraction of the images, and every remaining group goes to train.
    Each split gets at least one group and train always keeps the rest, so a dataset with only a
    handful of subjects still trains on most of them (the 5 Dec NTHU run had 4 subjects and the
    old per-group hash bucket left train with one).
    """
    extra = [i for i in items if i.source != "main"]  # extra data: training only
    items = [i for i in items if i.source == "main"]
    groups = sorted({i.group for i in items})
    if len(groups) < 3:
        raise ValueError(f"need at least 3 groups to split, got {len(groups)}")
    size = Counter(i.group for i in items)
    order = sorted(groups, key=lambda g: hashlib.sha1(f"{salt}:{g}".encode()).hexdigest())
    total = len(items)
    where: dict[str, str] = {}
    pos = 0
    for split, frac in (("test", fractions[2]), ("val", fractions[1])):
        got = 0
        # Leave at least one group for each split still to fill, and at least one for train.
        while pos < len(order) - (2 if split == "test" else 1) and (got == 0 or got < frac * total):
            where[order[pos]] = split
            got += size[order[pos]]
            pos += 1
    for g in order[pos:]:
        where[g] = "train"
    out: dict[str, list[Item]] = {"train": list(extra), "val": [], "test": []}
    for i in items:
        out[where[i.group]].append(i)
    return out
