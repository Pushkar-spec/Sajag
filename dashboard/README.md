# Sajag dashboard

Fleet / family web dashboard (React + Vite, Chart.js, Leaflet + OSM tiles). Reads only scores
and events from the backend; viewers see only drivers linked to them.

```bash
# backend with demo data (prints a viewer token)
cd ../backend && python -m app.seed && uvicorn app.main:app --port 8000
# dashboard
npm install && npm run dev        # http://localhost:5174, sign in with the token
npm test && npm run lint && npm run build
```

Views: open SOS alerts (polled every 10 s, acknowledge), driver list with 7-day safety,
30-day safety / risk trend (chart or table), trip list and event timeline, and a
harsh-braking hotspots map (only cells with events from ≥ 3 drivers).
Set `VITE_API_URL` to pre-fill the server address.
