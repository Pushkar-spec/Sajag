import { safetyBand } from './api';

const TONES = {
  good: 'bg-green-100 text-green-900',
  warning: 'bg-amber-100 text-amber-900',
  critical: 'bg-red-100 text-red-900',
  none: 'bg-slate-100 text-slate-600',
};
const ICON = { good: '✓', warning: '!', critical: '⚠', none: '–' };

/** Safety score with a text label and icon (status is never colour alone). */
export function SafetyBadge({ score }: { score: number | null }) {
  const b = safetyBand(score);
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${TONES[b.tone]}`}
    >
      <span aria-hidden>{ICON[b.tone]}</span>
      {score != null ? `${Math.round(score)} · ` : ''}
      {b.label}
    </span>
  );
}
