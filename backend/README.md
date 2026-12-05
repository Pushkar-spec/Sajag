# Sajag backend (FastAPI)

Thin API for scores and events only (never video). Contract: `../docs/SPECIFICATION.md` §3.

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
uvicorn app.main:app --reload --port 8000     # docs at http://localhost:8000/docs
python -m app.cli create-viewer --kind fleet --name "Demo Fleet"
python -m app.seed                             # synthetic demo fleet for the dashboard
pytest -q && ruff check app tests
```

- Phones authenticate with `X-Device-Key` (from `POST /api/v1/devices/register`).
- Dashboard viewers use `Authorization: Bearer <token>` and only see linked devices.
- Event and SOS ingest is idempotent on the client UUID (`ON CONFLICT DO NOTHING`).
- Locations are rounded to ~100 m on ingest; hotspot cells need ≥ 3 distinct drivers.
- `DATABASE_URL` switches SQLite → Postgres. Not done yet: SSE stream (dashboard polls), Alembic.
