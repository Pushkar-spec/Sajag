import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { SessionView } from '../engine/DriveSession';
import type { FaceTemporalMetrics } from '../pipeline/face/episodes';
import type { TdEyeDiagnostics } from '../pipeline/face/tdEye';
import type { TrueDepthStats } from '../sources/TrueDepthSource';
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
  td: null,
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
    const td = tdStats({ trackedRatio10s: 0.4, ambientIntensity: 12 });
    const html = renderToStaticMarkup(
      <FaceMonitor view={view({ faceSource: 'truedepth', trueDepth: td })} />,
    );
    expect(html).toContain('iPhone TrueDepth');
    expect(html).toContain('light 12 lm');
    expect(html).toContain('40 %');
    expect(html).toContain('TrueDepth is losing your face');
    expect(html).toContain('measuring…');
  });

  it('TrueDepth: shows how clean the eye reading is and asks for light when it is noisy', () => {
    const d: TdEyeDiagnostics = {
      logic: 'adaptive',
      value: 0.1,
      noise: 0.24,
      reliability: 'poor',
      reliabilityReason: 'noise',
      leftShare: 0.8,
      rangeScale: 0.7,
      windowMs: 300,
      openRaw: 0.2,
      closedCutRaw: 0.6,
      closedAdaptive: false,
      closedSimple: false,
      lookRise: 0.02,
      lookingDown: false,
    };
    const html = renderToStaticMarkup(
      <FaceMonitor
        view={view({ faceSource: 'truedepth', trueDepth: tdStats({ faceLight: 2 }) }, { td: d })}
      />,
    );
    expect(html).toContain('noisy');
    expect(html).toContain('noise 0.24');
    expect(html).toContain('left/right 80/20 %');
    expect(html).toContain('Add light');
    expect(html).toContain('face light');
  });
});

function tdStats(o: Partial<TrueDepthStats> = {}): TrueDepthStats & { logging: boolean } {
  return {
    framesPerSec: 30,
    trackedRatio10s: 1,
    ambientIntensity: 300,
    lastStatus: null,
    exposureMs: 16,
    grain: 0.2,
    camera: { fps: 60, width: 1280, height: 720, hdr: false, lowLight: false },
    nightCamera: 'auto',
    faceLight: 0,
    logging: false,
    ...o,
  };
}
