from pathlib import Path

from eye_yawn.datasets import folder_label, index_folder, split_by_group


def _touch(p: Path) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(b"")


def test_folder_keywords():
    assert folder_label(("train", "NotDrowsy"), "eye") == 0
    assert folder_label(("train", "Drowsy"), "eye") == 1
    assert folder_label(("data", "val", "awake"), "eye") == 0
    assert folder_label(("Closed_Eyes",), "eye") == 1
    assert folder_label(("no_yawn",), "yawn") == 0
    assert folder_label(("Yawning",), "yawn") == 1
    assert folder_label(("SleepyCombination",), "yawn") is None
    assert folder_label(("x", "weird"), "yawn", {"weird": 1}) == 1


def test_mrl_filenames_give_label_and_subject(tmp_path):
    # MRL: subject_image_gender_glasses_EYESTATE_reflections_lighting_sensor (eye state 1 = open)
    _touch(tmp_path / "train" / "awake" / "s0001_00001_0_0_1_0_0_01.png")
    _touch(tmp_path / "train" / "sleepy" / "s0002_00002_0_0_0_0_0_01.png")
    items, report = index_folder(tmp_path, "eye")
    by_group = {i.group: i.label for i in items}
    assert by_group == {"mrl_s0001": 0, "mrl_s0002": 1}
    assert report["group_rule"] == {"mrl_subject": 2}


def test_nthu_style_index_and_group_split(tmp_path):
    for cls in ("Yawning", "NotDrowsy", "SleepyCombination"):
        for subj in range(1, 9):
            for frame in range(3):
                _touch(tmp_path / cls / f"{subj:03d}_glasses_{cls}_{frame}.jpg")
    items, report = index_folder(tmp_path, "yawn", unmatched_label=0)
    assert report["labels"] == {1: 24, 0: 48} or report["labels"] == {0: 48, 1: 24}
    assert report["n_groups"] == 8
    splits = split_by_group(items)
    groups = [{i.group for i in splits[k]} for k in ("train", "val", "test")]
    assert all(groups)
    assert not (groups[0] & groups[1] or groups[0] & groups[2] or groups[1] & groups[2])
    assert split_by_group(items) == splits  # deterministic


def test_split_with_few_groups_trains_on_most_of_them():
    from eye_yawn.datasets import Item

    # Four subjects, like the 5 Dec NTHU-DDD Kaggle copy: train must get two of them.
    items = [
        Item(f"{g}_{k}.png", k % 2, g)
        for g in ("subj_001", "subj_002", "subj_005", "subj_006")
        for k in range(50)
    ]
    splits = split_by_group(items)
    n_groups = {k: len({i.group for i in v}) for k, v in splits.items()}
    assert n_groups == {"train": 2, "val": 1, "test": 1}


def test_split_by_images_on_many_groups():
    from eye_yawn.datasets import Item

    items = [Item(f"{g}_{k}.png", 0, f"s{g:02d}") for g in range(37) for k in range(20 + g * 5)]
    splits = split_by_group(items)
    frac = {k: len(v) / len(items) for k, v in splits.items()}
    assert frac["train"] > 0.6 and 0.1 < frac["test"] < 0.3 and 0.1 < frac["val"] < 0.3


def test_relabel_by_mar_turns_video_labels_into_frame_labels():
    from eye_yawn.datasets import Item, relabel_by_mar

    items = []
    for person in ("p1", "p2"):
        base = 0.1 if person == "p1" else 0.2  # people differ: cut-offs are per person
        items += [Item(f"{person}_n{k}.png", 0, person, "main", base + 0.002 * k) for k in range(100)]
        items += [
            Item(f"{person}_closed.png", 1, person, "main", base),  # yawning video, mouth closed
            Item(f"{person}_mid.png", 1, person, "main", base + 0.17),  # ambiguous
            Item(f"{person}_wide.png", 1, person, "main", base + 0.6),  # real yawn frame
        ]
    items.append(Item("extra_yawn.png", 1, "extra/x", "extra", None))
    out, report = relabel_by_mar(items)
    by_path = {i.path: i.label for i in out}
    assert by_path["p1_wide.png"] == 1 and by_path["p2_wide.png"] == 1
    assert by_path["p1_closed.png"] == 0 and by_path["p2_closed.png"] == 0
    assert "p1_mid.png" not in by_path and "p2_mid.png" not in by_path
    assert by_path["extra_yawn.png"] == 1  # frame-labelled extra data is untouched
    assert report["yawn_frames"] == 2 and report["ambiguous_dropped"] == 2


def test_extra_items_only_train():
    from eye_yawn.datasets import Item

    items = [Item(f"{g}_{k}.png", k % 2, g) for g in ("a", "b", "c", "d") for k in range(20)]
    items += [Item(f"x{k}.png", 1, f"extra/x{k}", "extra") for k in range(5)]
    splits = split_by_group(items)
    assert all(i.source == "main" for k in ("val", "test") for i in splits[k])
    assert sum(i.source == "extra" for i in splits["train"]) == 5
