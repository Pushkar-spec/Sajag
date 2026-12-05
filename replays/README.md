# Replay sessions

Format: `../docs/SPECIFICATION.md` §7 (`face.webm` + `sensors.jsonl` + `meta.json`), plus the
`report.json` the app exports after a replay (see `../scripts/README.md`).

Record with **Record session** on the drive screen (parked or as a passenger only, with consent).
Videos are git-ignored; share them through the team drive and commit only `meta.json`,
`sensors.jsonl` and `report.json`.

`samples/` holds synthetic sensor logs from `scripts/make_sensor_log.py`. The app bundles them, so
**Replay** can pair any parked face video with a moving log:

| Log | Use it for |
| :-- | :-- |
| `cruise_50kmh.jsonl` | S3: microsleep at 50 km/h (safety override) |
| `cruise_45kmh.jsonl` | S5: looking down at a phone at 45 km/h |
| `swerve_at_20s.jsonl` | S7: long blinks + swerve (fusion emergency); shift it so the swerve lands after the blinks |
| `harsh_brake_at_20s.jsonl` | harsh braking at 50 km/h |
| `speeding_75kmh.jsonl` | S8: speeding (needs an OSM limit below 68 km/h at the logged location) |
