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
