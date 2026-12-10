/** Driver list → driver detail (30-day trend, profile, trips) → trip timeline. */
import { useState } from 'react';
import { Api, EVENT_LABELS, timeAgo, type DriverOverview, type Trip } from './api';
import { SafetyBadge } from './Badge';
import { ProfilePanel } from './ProfilePanel';
import { TrendChart } from './TrendChart';
import { usePoll } from './usePoll';

export function DriversView({ api }: { api: Api }) {
  const { data, error } = usePoll(() => api.drivers(), 30_000, [api]);
  const [selected, setSelected] = useState<DriverOverview | null>(null);

  if (selected) return <DriverDetail api={api} driver={selected} onBack={() => setSelected(null)} />;
  if (error) return <p className="text-red-700">{error}</p>;
  if (!data) return <p className="text-slate-500">Loading drivers…</p>;
  if (data.length === 0)
    return (
      <p className="rounded bg-white p-4 text-slate-600">
        No linked drivers yet. Share your invite code with drivers.
      </p>
    );

  return (
    <div className="overflow-x-auto rounded-xl bg-white shadow">
      <table className="w-full text-left text-sm">
        <thead className="border-b text-xs uppercase text-slate-500">
          <tr>
            <th className="p-3">Driver</th>
            <th className="p-3">Last seen</th>
            <th className="p-3 text-right">Trips (7 d)</th>
            <th className="p-3">Safety (7 d)</th>
            <th className="p-3">SOS</th>
          </tr>
        </thead>
        <tbody>
          {data.map((d) => (
            <tr
              key={d.device_id}
              className="cursor-pointer border-b last:border-0 hover:bg-slate-50"
              onClick={() => setSelected(d)}
            >
              <td className="p-3 font-medium text-blue-800 underline-offset-2 hover:underline">
                {d.display_name}
              </td>
              <td className="p-3 text-slate-600">{timeAgo(d.last_seen)}</td>
              <td className="p-3 text-right tabular-nums">{d.trips_7d}</td>
              <td className="p-3">
                <SafetyBadge score={d.avg_safety_7d} />
              </td>
              <td className="p-3">
                {d.open_sos > 0 ? <span className="font-bold text-red-700">⚠ {d.open_sos} open</span> : '–'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DriverDetail({ api, driver, onBack }: { api: Api; driver: DriverOverview; onBack: () => void }) {
  const trend = usePoll(() => api.trend(driver.device_id, 30), null, [api, driver.device_id]);
  const trips = usePoll(() => api.trips(driver.device_id, 20), null, [api, driver.device_id]);
  const [trip, setTrip] = useState<Trip | null>(null);

  return (
    <div className="flex flex-col gap-4">
      <button className="self-start text-sm text-blue-700 underline" onClick={onBack}>
        ← All drivers
      </button>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-bold">{driver.display_name}</h2>
        <SafetyBadge score={driver.avg_safety_7d} />
        <span className="text-sm text-slate-600">last seen {timeAgo(driver.last_seen)}</span>
      </div>
      <section className="rounded-xl bg-white p-4 shadow">
        <h3 className="font-semibold">Safety score and average risk, last 30 days</h3>
        {trend.data ? <TrendChart points={trend.data} /> : <p className="text-slate-500">Loading…</p>}
      </section>
      <section className="rounded-xl bg-white p-4 shadow">
        <ProfilePanel api={api} deviceId={driver.device_id} />
      </section>
      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-xl bg-white p-4 shadow">
          <h3 className="mb-2 font-semibold">Recent trips</h3>
          <ul className="flex flex-col divide-y text-sm">
            {(trips.data ?? []).map((t) => (
              <li key={t.trip_id}>
                <button
                  className={`flex w-full items-center justify-between gap-2 p-2 text-left hover:bg-slate-50 ${
                    trip?.trip_id === t.trip_id ? 'bg-slate-100' : ''
                  }`}
                  onClick={() => setTrip(t)}
                >
                  <span>
                    {new Date(t.started_at).toLocaleString()}
                    <span className="block text-xs text-slate-500">
                      {t.distance_km?.toFixed(1) ?? '–'} km · {Math.round(t.duration_min ?? 0)} min · peak
                      risk {Math.round(t.max_risk ?? 0)}
                    </span>
                  </span>
                  <SafetyBadge score={t.safety_score} />
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section className="rounded-xl bg-white p-4 shadow">
          {trip ? (
            <TripTimeline api={api} trip={trip} />
          ) : (
            <p className="text-sm text-slate-500">Select a trip to see its events.</p>
          )}
        </section>
      </div>
    </div>
  );
}

function TripTimeline({ api, trip }: { api: Api; trip: Trip }) {
  const { data, error } = usePoll(() => api.tripEvents(trip.trip_id), null, [api, trip.trip_id]);
  return (
    <div>
      <h3 className="mb-2 font-semibold">Trip timeline</h3>
      {error && <p className="text-red-700">{error}</p>}
      {data && data.length === 0 && <p className="text-sm text-slate-500">No events on this trip.</p>}
      <ol className="flex max-h-96 flex-col gap-1 overflow-y-auto text-sm">
        {(data ?? []).map((e) => (
          <li key={e.id} className="flex justify-between gap-2 border-l-4 border-slate-300 py-1 pl-2">
            <span>
              <span className="tabular-nums text-slate-500">
                {new Date(e.started_at).toLocaleTimeString()}
              </span>{' '}
              <b>{EVENT_LABELS[e.type] ?? e.type}</b>
              {e.duration_ms >= 1000 && (
                <span className="text-slate-500"> · {(e.duration_ms / 1000).toFixed(1)} s</span>
              )}
            </span>
            <span className="text-right text-xs text-slate-600">
              {e.speed_kmh != null ? `${Math.round(e.speed_kmh)} km/h · ` : ''}risk {Math.round(e.risk_score)}
              {e.alert_level >= 2 ? ` · alarm L${e.alert_level}` : ''}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
