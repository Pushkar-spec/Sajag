/**
 * ReplaySource: plays a recorded face video and a sensors.jsonl log on one clock (video time),
 * at 1×, 2× or 4×. Detectors cannot tell it apart from LiveSource.
 * Without a video it replays the sensor log alone on a timer.
 */
import type { SensorSample } from '../types';
import type { SampleBus, SignalSource } from './SampleBus';

type RVFCVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
};

export class ReplaySource implements SignalSource {
  readonly kind = 'replay' as const;
  readonly video: HTMLVideoElement | null;
  private idx = 0;
  private stopped = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private url: string | null = null;
  onEnded: (() => void) | null = null;
  durationMs = 0;
  currentMs = 0;

  constructor(
    videoFile: File | Blob | null,
    private readonly sensors: SensorSample[],
    private rate = 1,
  ) {
    if (videoFile) {
      this.video = document.createElement('video');
      this.video.playsInline = true;
      this.video.muted = true;
      this.url = URL.createObjectURL(videoFile);
      this.video.src = this.url;
    } else {
      this.video = null;
    }
    this.durationMs = sensors.length ? sensors[sensors.length - 1].t : 0;
  }

  setRate(r: number) {
    this.rate = r;
    if (this.video) this.video.playbackRate = r;
  }

  private flushSensors(bus: SampleBus, uptoMs: number) {
    while (this.idx < this.sensors.length && this.sensors[this.idx].t <= uptoMs) {
      bus.publish(this.sensors[this.idx]);
      this.idx += 1;
    }
  }

  async start(bus: SampleBus): Promise<void> {
    this.stopped = false;
    this.idx = 0;
    if (this.video) {
      const v = this.video as RVFCVideo;
      await new Promise<void>((res, rej) => {
        v.onloadedmetadata = () => res();
        v.onerror = () => rej(new Error('Could not load the replay video'));
      });
      if (Number.isFinite(v.duration)) this.durationMs = Math.max(this.durationMs, v.duration * 1000);
      v.playbackRate = this.rate;
      v.onended = () => {
        this.flushSensors(bus, Infinity);
        this.onEnded?.();
      };
      const onFrame = (t: number) => {
        this.currentMs = t;
        this.flushSensors(bus, t);
        bus.publish({ kind: 'frame', t, frame: v });
      };
      if (v.requestVideoFrameCallback) {
        const loop = (_now: number, meta: { mediaTime: number }) => {
          if (this.stopped) return;
          onFrame(meta.mediaTime * 1000);
          v.requestVideoFrameCallback!(loop);
        };
        v.requestVideoFrameCallback(loop);
      } else {
        const loop = () => {
          if (this.stopped) return;
          onFrame(v.currentTime * 1000);
          requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
      }
      await v.play();
    } else {
      let simT = 0;
      let last = performance.now();
      this.timer = setInterval(() => {
        const now = performance.now();
        simT += (now - last) * this.rate;
        last = now;
        this.currentMs = simT;
        this.flushSensors(bus, simT);
        if (this.idx >= this.sensors.length) {
          this.stop();
          this.onEnded?.();
        }
      }, 50);
    }
  }

  stop() {
    this.stopped = true;
    this.video?.pause();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  dispose() {
    this.stop();
    if (this.url) URL.revokeObjectURL(this.url);
  }
}
