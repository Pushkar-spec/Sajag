/**
 * LiveSource: front camera frames, DeviceMotion (~60 Hz) and Geolocation (~1 Hz) on the
 * performance.now() clock. Frames are processed in memory and discarded: this module never
 * stores or uploads video. An optional simulated speed exists for parked demos only and is
 * clearly flagged in the UI.
 */
import type { GeoSample, MotionSample } from '../types';
import type { SampleBus, SignalSource } from './SampleBus';

type RVFCVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

export interface LiveOptions {
  /** Parked demo only: publish a fixed GPS speed every second instead of trusting GPS speed. */
  simulatedSpeedKmh?: number | null;
  width?: number;
  /**
   * false: motion + GPS only, no camera (TrueDepthSource supplies the face instead, because
   * ARKit and the web camera cannot use the front camera at the same time). Default true.
   */
  camera?: boolean;
}

/** Must be called from a user tap on iOS before motion events are delivered. */
export async function requestMotionPermission(): Promise<boolean> {
  const DME = (globalThis as unknown as { DeviceMotionEvent?: { requestPermission?: () => Promise<string> } })
    .DeviceMotionEvent;
  if (DME?.requestPermission) {
    try {
      return (await DME.requestPermission()) === 'granted';
    } catch {
      return false;
    }
  }
  return true;
}

export class LiveSource implements SignalSource {
  readonly kind = 'live' as const;
  readonly video: HTMLVideoElement;
  stream: MediaStream | null = null;
  private stopped = false;
  private frameHandle: number | null = null;
  private geoWatch: number | null = null;
  private simTimer: ReturnType<typeof setInterval> | null = null;
  private onMotion: ((e: DeviceMotionEvent) => void) | null = null;
  private lastFix: { lat: number; lon: number } | null = null;
  motionSeen = false;
  geoError: string | null = null;

  constructor(private readonly opts: LiveOptions = {}) {
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
  }

  async start(bus: SampleBus): Promise<void> {
    this.stopped = false;
    if (this.opts.camera !== false) await this.startCamera(bus);
    this.startSensors(bus);
  }

  private async startCamera(bus: SampleBus) {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: 'user', width: { ideal: this.opts.width ?? 640 }, height: { ideal: 480 } },
    });
    this.video.srcObject = this.stream;
    await this.video.play();

    // ---- Camera frames ----
    const v = this.video as RVFCVideo;
    if (v.requestVideoFrameCallback) {
      const loop = () => {
        if (this.stopped) return;
        bus.publish({ kind: 'frame', t: performance.now(), frame: this.video });
        this.frameHandle = v.requestVideoFrameCallback!(loop);
      };
      this.frameHandle = v.requestVideoFrameCallback(loop);
    } else {
      const loop = () => {
        if (this.stopped) return;
        bus.publish({ kind: 'frame', t: performance.now(), frame: this.video });
        this.frameHandle = requestAnimationFrame(loop);
      };
      this.frameHandle = requestAnimationFrame(loop);
    }
  }

  private startSensors(bus: SampleBus) {
    // ---- Motion ----
    this.onMotion = (e: DeviceMotionEvent) => {
      const g = e.accelerationIncludingGravity;
      if (!g || g.x == null || g.y == null || g.z == null) return;
      this.motionSeen = true;
      const a = e.acceleration;
      const r = e.rotationRate;
      const s: MotionSample = {
        kind: 'motion',
        t: performance.now(),
        acc: a && a.x != null && a.y != null && a.z != null ? [a.x, a.y, a.z] : null,
        accG: [g.x, g.y, g.z],
        gyro: [r?.alpha ?? 0, r?.beta ?? 0, r?.gamma ?? 0],
      };
      bus.publish(s);
    };
    window.addEventListener('devicemotion', this.onMotion);

    // ---- GPS ----
    const sim = this.opts.simulatedSpeedKmh;
    if ('geolocation' in navigator) {
      this.geoWatch = navigator.geolocation.watchPosition(
        (p) => {
          this.lastFix = { lat: p.coords.latitude, lon: p.coords.longitude };
          if (sim != null) return; // simulated speed owns the speed channel
          const g: GeoSample = {
            kind: 'geo',
            t: performance.now(),
            lat: p.coords.latitude,
            lon: p.coords.longitude,
            speedKmh: p.coords.speed != null ? p.coords.speed * 3.6 : null,
            accuracyM: p.coords.accuracy,
            heading: p.coords.heading,
          };
          bus.publish(g);
        },
        (err) => {
          this.geoError = err.message;
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 },
      );
    }
    if (sim != null) {
      this.simTimer = setInterval(() => {
        bus.publish({
          kind: 'geo',
          t: performance.now(),
          lat: this.lastFix?.lat ?? NaN,
          lon: this.lastFix?.lon ?? NaN,
          speedKmh: sim,
          accuracyM: 5,
          heading: null,
        });
      }, 1000);
    }
  }

  stop() {
    this.stopped = true;
    const v = this.video as RVFCVideo;
    if (this.frameHandle != null) {
      if (v.cancelVideoFrameCallback) v.cancelVideoFrameCallback(this.frameHandle);
      else cancelAnimationFrame(this.frameHandle);
    }
    if (this.onMotion) window.removeEventListener('devicemotion', this.onMotion);
    if (this.geoWatch != null) navigator.geolocation.clearWatch(this.geoWatch);
    if (this.simTimer) clearInterval(this.simTimer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.video.srcObject = null;
  }
}
