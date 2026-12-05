# Scripts

| Script | What it does |
| :-- | :-- |
| `evaluate_replay.py` | Fills tables E2 (event precision / recall / delay) and E3 (fusion vs camera-only vs motion-only) from replay sessions. |
| `make_sensor_log.py` | Builds synthetic `sensors.jsonl` logs (cruise, harsh brake, swerve, speeding). Committed samples live in `replays/samples/`. |

## Evaluating replays

1. Record a session on the phone (**Record session**, parked or as a passenger), or pair a parked face
   video with a sample log in **Replay**.
2. Put `face.webm`, `sensors.jsonl` (optional) and a `meta.json` in `replays/<session>/`:
   ```json
   { "scenario": "S3", "consent": true, "simulated": true,
     "labels": [{ "type": "microsleep", "start": 31200, "end": 33700 }] }
   ```
   Label times are milliseconds from the start of the video.
3. Run the replay in the app; on the trip summary tap **Download replay report** and save it as
   `replays/<session>/report.json`.
4. `python scripts/evaluate_replay.py replays/*/ --out docs/evaluation.md`

Scenario ids follow `docs/DEMO_AND_EVALUATION.md` §3 (S1, S6, S11 are normal driving; S3, S5, S7 are emergencies).

Tests: `pytest scripts`.
