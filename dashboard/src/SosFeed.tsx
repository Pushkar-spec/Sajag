/** Live SOS feed (polled every 10 s) with acknowledge. Status shown with icon + text, not colour alone. */
import { Api, EVENT_LABELS, timeAgo } from './api';
import { usePoll } from './usePoll';

export function SosFeed({ api }: { api: Api }) {
  const { data, error, refresh } = usePoll(() => api.openSos(), 10_000, [api]);
  if (error)
    return <p className="rounded bg-amber-100 p-2 text-sm text-amber-900">SOS feed unavailable: {error}</p>;
  if (!data || data.length === 0) {
    return (
      <p className="rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-600">
        ✓ No open SOS alerts. Checking every 10 seconds.
      </p>
    );
  }
  return (
    <section className="flex flex-col gap-2" aria-live="assertive">
      {data.map((s) => (
        <div
          key={s.id}
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border-2 border-red-600 bg-red-50 p-3"
        >
          <div>
            <p className="font-bold text-red-800">⚠ SOS: {s.display_name}</p>
            <p className="text-sm text-slate-700">
              Risk {Math.round(s.risk_score)} · {s.reasons.map((r) => EVENT_LABELS[r] ?? r).join(', ')} ·{' '}
              {timeAgo(s.created_at)}
            </p>
            {s.lat != null && s.lon != null && (
              <a
                className="text-sm text-blue-700 underline"
                target="_blank"
                rel="noreferrer"
                href={`https://www.openstreetmap.org/?mlat=${s.lat}&mlon=${s.lon}#map=16/${s.lat}/${s.lon}`}
              >
                Open location on map
              </a>
            )}
          </div>
          <button
            className="rounded bg-red-700 px-4 py-2 font-semibold text-white"
            onClick={() => api.ackSos(s.id).then(refresh)}
          >
            Acknowledge
          </button>
        </div>
      ))}
    </section>
  );
}
