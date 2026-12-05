/** Semicircular Driver Risk Score gauge (0–100). */
export function Gauge({ value, color, label }: { value: number; color: string; label: string }) {
  const v = Math.max(0, Math.min(100, value));
  const r = 80;
  const c = Math.PI * r;
  return (
    <svg viewBox="0 0 200 120" className="w-64" role="img" aria-label={`Risk ${Math.round(v)}: ${label}`}>
      <path
        d="M20 100 A80 80 0 0 1 180 100"
        fill="none"
        stroke="#334155"
        strokeWidth="16"
        strokeLinecap="round"
      />
      <path
        d="M20 100 A80 80 0 0 1 180 100"
        fill="none"
        stroke={color}
        strokeWidth="16"
        strokeLinecap="round"
        strokeDasharray={`${(v / 100) * c} ${c}`}
        style={{ transition: 'stroke-dasharray 0.3s' }}
      />
      <text x="100" y="88" textAnchor="middle" fontSize="40" fontWeight="800" fill="white">
        {Math.round(v)}
      </text>
      <text x="100" y="114" textAnchor="middle" fontSize="14" fontWeight="700" fill={color}>
        {label}
      </text>
    </svg>
  );
}
