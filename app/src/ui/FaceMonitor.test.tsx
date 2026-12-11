import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SessionView } from '../engine/DriveSession';
import type { FaceTemporalMetrics } from '../pipeline/face/episodes';
import { FaceMonitor } from './FaceMonitor';

const metrics: FaceTemporalMetrics = {
  perclos: null,
  blinksPerMin: null,
  meanClosureMs: null,
  longestClosureMs: null,
  currentClosureMs: 0,
  yawns: 0,
  meanYawnMs: null,
  currentYawnMs: 0,
  nodsPerMin: 0,
  tdOpenLevel: null,
  tdClosedCut: null,
};

const view = (o: Partial<SessionView>, m: Partial<FaceTemporalMetrics> = {}) =>
  ({
    faceSource: 'camera',
    trueDepth: null,
    fps: 24,
    snapshot: { faceMetrics: { ...metrics, ...m } },
    ...o,
  }) as unknown as SessionView;

describe('FaceMonitor', () => {
  it('shows "--" rather than a fake zero before there is enough history', () => {
    const html = renderToStaticMarkup(<FaceMonitor view={view({})} />);
    expect(html).toContain('PERCLOS (60 s)');
    expect(html).toMatch(/--<\/div><div[^>]*>PERCLOS/);
    expect(html).toContain('24 fps');
  });

  it('shows the measurements once available', () => {
    const html = renderToStaticMarkup(
      <FaceMonitor view={view({}, { perclos: 0.12, blinksPerMin: 17, yawns: 2 })} />,
    );
    expect(html).toContain('12 %');
    expect(html).toContain('17');
  });

  it('TrueDepth: shows tracking share and light, and warns when tracking is weak', () => {
    const td = {
      framesPerSec: 30,
      trackedRatio10s: 0.4,
      ambientIntensity: 12,
      lastStatus: null,
      logging: false,
    };
    const html = renderToStaticMarkup(
      <FaceMonitor view={view({ faceSource: 'truedepth', trueDepth: td })} />,
    );
    expect(html).toContain('iPhone TrueDepth');
    expect(html).toContain('light 12 lm');
    expect(html).toContain('40 %');
    expect(html).toContain('TrueDepth is losing your face');
  });
});
