/**
 * SessionRecorder (opt-in, local only): records the camera stream with MediaRecorder and every
 * sensor sample to JSONL on the same clock, for replay mode. Recordings stay on the device:
 * this module never uploads anything; the user downloads the files explicitly.
 */
import type { SensorSample } from '../types';
import { toJsonl } from './replayFormat';

export interface Recording {
  video: Blob;
  sensorsJsonl: string;
  meta: Record<string, unknown>;
}

export class SessionRecorder {
  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private samples: SensorSample[] = [];
  private t0 = 0;
  active = false;

  start(stream: MediaStream) {
    this.chunks = [];
    this.samples = [];
    this.t0 = performance.now();
    const mime = ['video/webm;codecs=vp9', 'video/webm', 'video/mp4'].find((m) =>
      MediaRecorder.isTypeSupported(m),
    );
    this.rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.rec.start(1000);
    this.active = true;
  }

  /** Records a sensor sample with its time relative to the start of the video. */
  add(s: SensorSample) {
    if (!this.active) return;
    this.samples.push({ ...s, t: Math.round((s.t - this.t0) * 10) / 10 });
  }

  async stop(scenario = 'unlabelled'): Promise<Recording | null> {
    if (!this.rec) return null;
    const rec = this.rec;
    const done = new Promise<void>((res) => (rec.onstop = () => res()));
    rec.stop();
    await done;
    this.active = false;
    this.rec = null;
    return {
      video: new Blob(this.chunks, { type: rec.mimeType || 'video/webm' }),
      sensorsJsonl: toJsonl(this.samples),
      meta: {
        device: navigator.userAgent,
        scenario,
        consent: true,
        createdAt: new Date().toISOString(),
        labels: [],
      },
    };
  }
}

export function download(name: string, data: Blob | string, type = 'application/octet-stream') {
  const blob = typeof data === 'string' ? new Blob([data], { type }) : data;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
