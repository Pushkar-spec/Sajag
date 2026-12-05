/**
 * Parsing for replay sessions (docs/SPECIFICATION.md §7): sensors.jsonl + optional meta.json.
 * Pure, so it is unit-tested without a browser.
 */
import type { SensorSample } from '../types';

export interface ReplayMeta {
  device?: string;
  scenario?: string;
  consent?: boolean;
  simulated?: boolean;
  /** Added to every sensor timestamp to align a log with a different face video. */
  sensorOffsetMs?: number;
  labels?: { type: string; start: number; end: number }[];
}

export function parseSensorsJsonl(text: string, offsetMs = 0): SensorSample[] {
  const out: SensorSample[] = [];
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    const l = line.trim();
    if (!l) continue;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(l);
    } catch {
      throw new Error(`sensors.jsonl line ${i + 1} is not valid JSON`);
    }
    const t = Number(o.t) + offsetMs;
    if (o.kind === 'motion') {
      out.push({
        kind: 'motion',
        t,
        acc: (o.acc as [number, number, number] | null) ?? null,
        accG: o.accG as [number, number, number],
        gyro: (o.gyro as [number, number, number]) ?? [0, 0, 0],
      });
    } else if (o.kind === 'geo') {
      out.push({
        kind: 'geo',
        t,
        lat: Number(o.lat),
        lon: Number(o.lon),
        speedKmh: o.speedKmh == null ? null : Number(o.speedKmh),
        accuracyM: Number(o.accuracyM ?? 10),
        heading: o.heading == null ? null : Number(o.heading),
      });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

export function toJsonl(samples: SensorSample[]): string {
  return samples.map((s) => JSON.stringify(s)).join('\n') + '\n';
}
