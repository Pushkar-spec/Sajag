/**
 * Trip summary → "Sajag insights (beta)": what was different from this driver's usual pattern,
 * how the fatigue trend evolved, and which context was used. Separates observed facts from
 * the suggestion, and says plainly when there is not enough data (spec §4.10, §6.8).
 */
import type { TripIntelligence } from '../intelligence/tripIntelligence';
import { METRICS, type MetricId } from '../personalization/metrics';
import { learning } from '../config/learning';

const TREND_LABEL: Record<string, string> = {
  insufficient_data: 'Not enough data (needs about {min} minutes with your face in view)',
  stable: 'Stable: no sustained rise in fatigue signs',
  worsening: 'Fatigue signs were rising',
  persistent: 'Fatigue signs stayed high',
};

export function TripInsights({ intel }: { intel: TripIntelligence }) {
  const b = intel.baseline;
  const devs = (b?.deviations ?? []).filter((d) => d.insightEligible);
  const fmt = (m: MetricId, v: number) => (METRICS[m].unit === 'ms' ? `${Math.round(v)} ms` : v.toFixed(2));
  return (
    <section className="rounded-xl bg-slate-800 p-4 text-sm">
      <h2 className="mb-2 font-semibold">Sajag insights (beta)</h2>

      {b && (
        <div className="mb-3">
          <h3 className="text-xs uppercase text-slate-400">Compared with your usual pattern</h3>
          {b.statusBefore !== 'active' ? (
            <p className="text-slate-300">
              Your personal baseline is {b.statusBefore === 'stale' ? 'out of date' : 'still being learned'},
              so no personal comparison yet. {b.learnedFromTrip ? 'This trip was added to it.' : ''}
            </p>
          ) : devs.length === 0 ? (
            <p className="text-slate-300">Nothing clearly different from your usual pattern.</p>
          ) : (
            <ul className="space-y-1">
              {devs.map((d) => {
                const m = d.metric as MetricId;
                return (
                  <li key={d.metric}>
                    {METRICS[m].insight}{' '}
                    <span className="text-slate-400">
                      (this trip {fmt(m, d.currentValue)}, usual {fmt(m, d.baselineCenter)})
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {!b.learnedFromTrip && b.excludedReason && (
            <p className="mt-1 text-xs text-slate-400">
              Not learned from this trip: {b.excludedReason.replace(/_/g, ' ')}.
            </p>
          )}
        </div>
      )}

      {intel.trend && (
        <div className="mb-3">
          <h3 className="text-xs uppercase text-slate-400">Fatigue trend</h3>
          <p className="text-slate-300">
            {TREND_LABEL[intel.trend.finalStatus]?.replace('{min}', String(learning().trendStartMin))}.
            Highest trend score {intel.trend.maxScore}/100
            {intel.trend.prompts ? `, ${intel.trend.prompts} break suggestion(s)` : ''}.
          </p>
          {intel.trend.transitions.some((t) => t.to === 'worsening' || t.to === 'persistent') && (
            <p className="mt-1 text-emerald-200">
              Suggestion: plan a break at the next safe place on long drives.
            </p>
          )}
        </div>
      )}

      {intel.context && (
        <div>
          <h3 className="text-xs uppercase text-slate-400">Context used</h3>
          <ul className="list-disc pl-5 text-slate-300">
            {intel.context.explanations.slice(0, 5).map((e) => (
              <li key={e}>{e}</li>
            ))}
            {intel.context.continuityGaps > 0 && (
              <li>{intel.context.continuityGaps} GPS gap(s) were not counted as continuous driving.</li>
            )}
          </ul>
        </div>
      )}
      <p className="mt-3 text-xs text-slate-500">
        Insights describe patterns, not a medical assessment. Thresholds are not yet validated on real drives.
      </p>
    </section>
  );
}
