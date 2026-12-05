/**
 * Road speed-limit lookup: OpenStreetMap `maxspeed` via the Overpass API, cached per ~100 m grid
 * cell, with conservative defaults by road class when the tag is missing (common in India).
 * This module does network I/O; the speeding detector itself stays pure.
 * Must never send anything but a coarse coordinate to Overpass.
 */
import * as T from '../../config/thresholds';

export interface SpeedLimit {
  limitKmh: number;
  roadClass: string | null;
  /** true when the limit is a default for the road class, not an OSM tag. */
  advisory: boolean;
  fetchedAt: number;
}

export interface LimitCache {
  get(key: string): Promise<SpeedLimit | undefined>;
  put(key: string, v: SpeedLimit): Promise<void>;
}

export const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';

export const gridKey = (lat: number, lon: number) => `${lat.toFixed(3)},${lon.toFixed(3)}`;

/** Parses an OSM maxspeed tag ("50", "60 mph", "IN:urban", "none") into km/h. */
export function parseMaxspeed(tag: string | undefined | null): number | null {
  if (!tag) return null;
  const v = tag.trim().toLowerCase();
  const m = v.match(/^(\d+(?:\.\d+)?)\s*(mph|km\/h|kmh|kph)?/);
  if (m) {
    const n = parseFloat(m[1]);
    return m[2] === 'mph' ? Math.round(n * 1.609) : n;
  }
  if (v.endsWith(':urban')) return 50;
  if (v.endsWith(':rural')) return 80;
  if (v.endsWith(':motorway')) return 100;
  return null;
}

export function defaultLimit(roadClass: string | null): number {
  if (!roadClass) return T.DEFAULT_LIMIT_KMH;
  const base = roadClass.replace(/_link$/, '');
  return T.DEFAULT_LIMIT_BY_ROAD_KMH[base] ?? T.DEFAULT_LIMIT_KMH;
}

interface OverpassWay {
  tags?: Record<string, string>;
  center?: { lat: number; lon: number };
}

/** Picks the limit from Overpass ways near the point (nearest way with a tag wins). */
export function limitFromWays(ways: OverpassWay[], lat: number, lon: number, now: number): SpeedLimit {
  const roads = ways.filter((w) => w.tags?.highway);
  const d2 = (w: OverpassWay) =>
    w.center ? (w.center.lat - lat) ** 2 + ((w.center.lon - lon) * Math.cos((lat * Math.PI) / 180)) ** 2 : 1;
  roads.sort((a, b) => d2(a) - d2(b));
  const nearest = roads[0];
  const roadClass = nearest?.tags?.highway ?? null;
  for (const w of roads) {
    const lim = parseMaxspeed(w.tags?.maxspeed);
    if (lim != null && w.tags?.highway === roadClass) {
      return { limitKmh: lim, roadClass, advisory: false, fetchedAt: now };
    }
  }
  return { limitKmh: defaultLimit(roadClass), roadClass, advisory: true, fetchedAt: now };
}

export class SpeedLimitService {
  private memo = new Map<string, SpeedLimit>();
  private lastQueryAt = -Infinity;
  private inflight: string | null = null;

  constructor(
    private readonly cache: LimitCache | null,
    private readonly fetcher: typeof fetch = (...a) => fetch(...a),
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Synchronous best guess for the current cell; triggers a background lookup if unknown. */
  current(lat: number, lon: number): SpeedLimit | null {
    const key = gridKey(lat, lon);
    const hit = this.memo.get(key);
    if (hit) return hit;
    void this.lookup(lat, lon);
    return null;
  }

  async lookup(lat: number, lon: number): Promise<SpeedLimit | null> {
    const key = gridKey(lat, lon);
    const mem = this.memo.get(key);
    if (mem) return mem;
    const cached = await this.cache?.get(key).catch(() => undefined);
    if (cached && this.now() - cached.fetchedAt < T.OSM_CACHE_TTL_MS) {
      this.memo.set(key, cached);
      return cached;
    }
    if (this.inflight === key || this.now() - this.lastQueryAt < T.OSM_MIN_QUERY_INTERVAL_MS) return null;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
    this.inflight = key;
    this.lastQueryAt = this.now();
    try {
      const q = `[out:json][timeout:10];way(around:${T.OSM_LOOKUP_RADIUS_M},${lat.toFixed(4)},${lon.toFixed(
        4,
      )})[highway];out tags center;`;
      const res = await this.fetcher(OVERPASS_URL, {
        method: 'POST',
        body: new URLSearchParams({ data: q }),
      });
      if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
      const json = (await res.json()) as { elements?: OverpassWay[] };
      const lim = limitFromWays(json.elements ?? [], lat, lon, this.now());
      this.memo.set(key, lim);
      await this.cache?.put(key, lim).catch(() => undefined);
      return lim;
    } catch {
      return null;
    } finally {
      this.inflight = null;
    }
  }
}
