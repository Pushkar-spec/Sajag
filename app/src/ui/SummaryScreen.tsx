/** Trip summary: safety score, top three reasons and one tip (SCORING_AND_ALERTS.md §9). */
import { EVENT_LABELS } from '../config/i18n';
import { tipFor, topReasons } from '../fusion/tripSummary';
import type { TripSummary } from '../types';
import { download } from '../sources/SessionRecorder';
import type { TripIntelligence } from '../intelligence/tripIntelligence';
import { TripInsights } from './TripInsights';

export function SummaryScreen({
  summary,
  report,
  intelligence,
  onDone,
}: {
  summary: TripSummary;
  report?: unknown;
  intelligence?: TripIntelligence | null;
  onDone: () => void;
}) {
  const s = summary;
  const color =
    s.safetyScore >= 80 ? 'text-emerald-400' : s.safetyScore >= 60 ? 'text-amber-400' : 'text-[#f87171]';
  const top = topReasons(s.counts);
  return (
    <div className="flex min-h-full items-start justify-center bg-gradient-to-br from-[#061027] via-[#0b2a6b] to-[#1764d8] p-4 sm:p-6">
      <div className="flex w-full max-w-xl flex-col gap-4 rounded-2xl border border-white/10 bg-[#0b1a33] p-6 shadow-2xl sm:p-8">
        <h1 className="text-2xl font-bold">Trip summary</h1>
        <div className="rounded-2xl bg-[#1c2a44] p-6 text-center">
          <div className={`text-6xl font-bold ${color}`}>{s.safetyScore}</div>
          <div className="text-slate-400">Safety score</div>
        </div>
        <div className="grid grid-cols-2 gap-2 text-center text-sm">
          <Stat label="Distance" value={`${s.distanceKm.toFixed(1)} km`} />
          <Stat label="Duration" value={`${Math.round(s.durationMin)} min`} />
          <Stat label="Average risk" value={`${s.avgRisk}`} />
          <Stat label="Peak risk" value={`${s.maxRisk}`} />
        </div>
        <section className="rounded-xl bg-[#1c2a44] p-4">
          <h2 className="mb-2 font-semibold">Top reasons</h2>
          {top.length === 0 ? (
            <p className="text-sm text-slate-400">No risky events. Well driven.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {top.map((k) => (
                <li key={k} className="flex justify-between">
                  <span>{EVENT_LABELS[k]}</span>
                  <span>× {s.counts[k]}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <p className="rounded-xl bg-[#0a3a3d] p-4 text-sm text-teal-50">{tipFor(s.counts)}</p>
        {intelligence && <TripInsights intel={intelligence} />}
        {report != null && (
          <button
            className="rounded-xl bg-indigo-600 p-3 font-semibold"
            onClick={() => download('report.json', JSON.stringify(report, null, 1), 'application/json')}
          >
            Download replay report (for evaluate_replay.py)
          </button>
        )}
        <button className="rounded-lg bg-white p-3 text-lg font-bold text-[#0b1640]" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-[#1c2a44] p-3">
      <div className="text-lg font-bold">{value}</div>
      <div className="text-xs text-slate-400">{label}</div>
    </div>
  );
}
