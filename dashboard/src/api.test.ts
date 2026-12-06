import { describe, expect, it } from 'vitest';
import { Api, safetyBand, signRates, timeAgo } from './api';

describe('dashboard api', () => {
  it('sends the bearer token and builds the bbox query', async () => {
    let seen: { url: string; auth: string } | null = null;
    const fetcher = (async (url: string, init: RequestInit) => {
      seen = { url, auth: (init.headers as Record<string, string>).Authorization };
      return new Response('[]');
    }) as unknown as typeof fetch;
    await new Api('https://api.test/', 'tok', fetcher).hotspots([77.5, 12.9, 77.7, 13]);
    expect(seen).toEqual({
      url: 'https://api.test/api/v1/hotspots?bbox=77.5000,12.9000,77.7000,13.0000',
      auth: 'Bearer tok',
    });
  });
  it('reports a bad token clearly', async () => {
    const fetcher = (async () => new Response('', { status: 401 })) as unknown as typeof fetch;
    await expect(new Api('https://x', 't', fetcher).drivers()).rejects.toThrow('Invalid viewer token');
  });
  it('labels safety bands', () => {
    expect(safetyBand(85).label).toBe('Safe');
    expect(safetyBand(70).tone).toBe('warning');
    expect(safetyBand(null).tone).toBe('none');
  });
  it('shows tiredness per hour of driving only where there was enough driving', () => {
    const driving = Array(24).fill(0);
    const signs = Array(24).fill(0);
    driving[9] = 120;
    signs[9] = 1;
    driving[22] = 30;
    signs[22] = 3;
    driving[14] = 10;
    signs[14] = 2;
    const r = signRates({ driving_min_by_hour: driving, fatigue_by_hour: signs });
    expect(r[9]).toBe(0.5);
    expect(r[22]).toBe(6);
    expect(r[14]).toBeNull();
    expect(r[0]).toBeNull();
  });
  it('formats relative times', () => {
    expect(timeAgo('2026-12-05T10:00:00Z', Date.parse('2026-12-05T10:05:00Z'))).toBe('5 min ago');
  });
});
