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

## Telegram SOS alerts (optional)

On an SOS the server messages every Telegram contact who opted in to that driver, with the
risk, the signs and a map pin. Contacts opt in themselves: the driver shares an invite link from
the app (Settings → Sajag cloud → SOS alerts on Telegram), the contact opens it and taps Start.
`/stop` in the chat unsubscribes. Only the chat id and first name are stored, and they are
deleted with the device.

1. In Telegram, open @BotFather, send `/newbot`, pick a name and a username ending in `bot`.
2. Copy the token it gives you into the server's environment as `TELEGRAM_BOT_TOKEN`
   (Vercel: project → Settings → Environment Variables), then redeploy. Never commit it.
3. The first "Invite a contact" tap points the bot's webhook at this server
   (`/api/v1/telegram/webhook`, checked with a secret derived from the token). Set
   `PUBLIC_API_URL` if the server sits behind a different public URL.

Without the token the invite endpoint answers 503 and an SOS sends nothing to Telegram. Limits:
5 contacts per driver, invite links valid 7 days, at most 6 SOS alerts per driver per hour; a
re-sent SOS (same id) never messages twice, and a Telegram failure never fails the SOS.
