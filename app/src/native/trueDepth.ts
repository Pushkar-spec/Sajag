/**
 * JavaScript side of the iPhone TrueDepth plugin (ios/App/App/SajagTrueDepthPlugin.swift).
 *
 * What crosses the bridge: numbers only. ARKit's processed face estimate (blend-shape
 * coefficients 0–1, a 4×4 face pose relative to the camera, tracking flags, an ambient light
 * estimate). Never an image, depth map or infrared frame: ARKit does not give apps the raw
 * Face ID infrared video, and this plugin does not send camera images either.
 *
 * In a normal browser (the PWA on Android or desktop) the plugin is not present:
 * `trueDepthSupport()` returns `{ supported: false }` and nothing else changes.
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface TrueDepthSupport {
  supported: boolean;
  platform: string;
  cameraPermission?: 'granted' | 'denied' | 'prompt';
  /** Why it is not supported, for the settings screen. */
  reason?: string;
}

/** ARKit blend-shape coefficients forwarded by the plugin (0 = neutral … 1 = maximum movement). */
export interface TrueDepthBlendShapes {
  eyeBlinkLeft: number;
  eyeBlinkRight: number;
  eyeSquintLeft: number;
  eyeSquintRight: number;
  eyeWideLeft: number;
  eyeWideRight: number;
  jawOpen: number;
  mouthClose: number;
  /** Gaze down (0–1). ARKit's eyeBlink can rise when the eyes look down; logged to study it. */
  eyeLookDownLeft?: number;
  eyeLookDownRight?: number;
}

/** One `faceMetrics` event. */
export interface TrueDepthFrame {
  /** Seconds on the iOS system-uptime clock (ARFrame.timestamp). */
  timestamp: number;
  seq: number;
  /** ARKit's own "face is tracked" flag. false = no face, or ARKit lost it (e.g. too dark). */
  tracked: boolean;
  blendShapes: TrueDepthBlendShapes | null;
  /** Face pose in camera space for the current screen orientation, 4×4 column-major. */
  faceTransform: number[] | null;
  /** ARKit light estimate in lumens (~1000 = well lit), null if unavailable. */
  ambientIntensity: number | null;
  ambientColorTemperature: number | null;
  cameraTracking: string;
  /** Camera exposure time of this frame, ms (ARCamera.exposureDuration). */
  exposureMs?: number | null;
  /** ARKit's estimate of image noise ("camera grain"), 0 = none … 1 = maximum. */
  grain?: number | null;
}

/** Video format in use (startTracking / setCameraMode). */
export interface TrueDepthCameraInfo {
  fps: number;
  width: number;
  height: number;
  /** HDR video allowed (iOS 16+ and a format that supports it). */
  hdr: boolean;
  /** Night camera mode requested (a slower format is used only if the iPhone offers one). */
  lowLight: boolean;
}

export interface TrueDepthStatus {
  status: 'failed' | 'interrupted' | 'resumed';
  message?: string;
}

export interface SajagTrueDepthPlugin {
  checkSupport(): Promise<TrueDepthSupport>;
  startTracking(options?: { maxRateHz?: number; lowLight?: boolean }): Promise<TrueDepthCameraInfo>;
  stopTracking(): Promise<void>;
  /** Night camera mode on / off while tracking (re-runs the session with the other video format). */
  setCameraMode(options: { lowLight: boolean }): Promise<TrueDepthCameraInfo>;
  /** Screen brightness 0–1 for the face light; null restores the brightness from before. */
  setFaceLight(options: { brightness: number | null }): Promise<void>;
  /** Writes a text file (the opt-in night-test log) to the app's Documents folder (Files app). */
  saveLog(options: { name: string; text: string }): Promise<{ path: string }>;
  addListener(event: 'faceMetrics', fn: (f: TrueDepthFrame) => void): Promise<PluginListenerHandle>;
  addListener(event: 'trackingStatus', fn: (s: TrueDepthStatus) => void): Promise<PluginListenerHandle>;
  removeAllListeners(): Promise<void>;
}

export const SajagTrueDepth = registerPlugin<SajagTrueDepthPlugin>('SajagTrueDepth');

/** Safe everywhere: false in a browser, on Android, or on an iPhone without TrueDepth. */
export async function trueDepthSupport(): Promise<TrueDepthSupport> {
  const platform = Capacitor.getPlatform();
  if (platform !== 'ios' || !Capacitor.isPluginAvailable('SajagTrueDepth')) {
    return { supported: false, platform, reason: 'Needs the Sajag iOS app on an iPhone with Face ID.' };
  }
  try {
    const s = await SajagTrueDepth.checkSupport();
    return s.supported ? s : { ...s, reason: 'This iPhone has no TrueDepth camera.' };
  } catch (e) {
    return { supported: false, platform, reason: e instanceof Error ? e.message : String(e) };
  }
}
