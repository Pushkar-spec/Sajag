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
  private bus: SampleBus | null = null;
  /** Parked demo speed now in force (can change during the trip from the drive screen). */
  private simKmh: number | null;
  motionSeen = false;
  geoError: string | null = null;

  constructor(private readonly opts: LiveOptions = {}) {
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.simKmh = opts.simulatedSpeedKmh ?? null;
  }

  /** Current simulated speed (null = real GPS speed). */
  get simulatedSpeedKmh(): number | null {
    return this.simKmh;
  }

  /**
   * Change the parked-demo speed during a trip (null = back to real GPS speed). The change is
   * published at once so the engine sees it on the next tick.
   */
  setSimulatedSpeed(kmh: number | null) {
    this.simKmh = kmh;
    if (this.simTimer) clearInterval(this.simTimer);
    this.simTimer = null;
    if (kmh != null && this.bus && !this.stopped) {
      this.publishSim();
      this.simTimer = setInterval(() => this.publishSim(), 1000);
    } else if (kmh == null && this.bus && !this.stopped) {
      // Back to GPS: speed is unknown until the next real fix (not the last simulated value).
      this.bus.publish({
        kind: 'geo',
        t: performance.now(),
        lat: NaN,
        lon: NaN,
        speedKmh: null,
        accuracyM: 5,
        heading: null,
      });
    }
  }

  private publishSim() {
    if (this.simKmh == null || !this.bus) return;
    this.bus.publish({
      kind: 'geo',
      t: performance.now(),
      lat: this.lastFix?.lat ?? NaN,
      lon: this.lastFix?.lon ?? NaN,
      speedKmh: this.simKmh,
      accuracyM: 5,
      heading: null,
      simulated: true,
    });
  }

  async start(bus: SampleBus): Promise<void> {
    this.stopped = false;
    this.bus = bus;
    if (this.opts.camera !== false) await this.startCamera(bus);
    this.startSensors(bus);
  }

  private async startCamera(bus: SampleBus) {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: 'user',
        width: { ideal: this.opts.width ?? 640 },
        height: { ideal: 480 },
        // Ask for 30 fps: without this, some Android phones drop to 15 fps in dim light.
        frameRate: { ideal: 30 },
      },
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
    if ('geolocation' in navigator) {
      this.geoWatch = navigator.geolocation.watchPosition(
        (p) => {
          this.lastFix = { lat: p.coords.latitude, lon: p.coords.longitude };
          if (this.simKmh != null) return; // simulated speed owns the speed channel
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
    if (this.simKmh != null) this.setSimulatedSpeed(this.simKmh);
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
