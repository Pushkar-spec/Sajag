/**
 * FaceTracker: runs MediaPipe Face Landmarker (VIDEO mode) on a frame and returns FaceFeatures.
 * The model and WASM runtime are bundled under /models and /mediapipe-wasm (no CDN at runtime).
 * Frames are read in memory only: landmarks never leave this module except as scalar features.
 */
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import type { FaceFeatures } from '../../types';
import type { EyeStateModel } from './EyeStateModel';
import { ear, headPoseFromMatrix, mar } from './features';
import { shapeVector } from '../../personalization/faceSignature';

export class FaceTracker {
  private lm: FaceLandmarker | null = null;
  private lastMpT = 0;
  private frameTimes: number[] = [];
  delegate: 'GPU' | 'CPU' = 'GPU';
  /** Optional eye-state model (second opinion on eye closure); null = rules only. */
  eyeModel: EyeStateModel | null = null;
  /** Also return the face proportions used to recognise the driver (live trips). */
  collectShape = false;
  /** Landmarks of the last processed frame (in memory only, for the face code); null = no face. */
  lastLandmarks: { x: number; y: number; z: number }[] | null = null;

  async init(): Promise<void> {
    const base = import.meta.env.BASE_URL;
    const fileset = await FilesetResolver.forVisionTasks(`${base}mediapipe-wasm`);
    const make = (delegate: 'GPU' | 'CPU') =>
      FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: `${base}models/face_landmarker.task`, delegate },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: true,
      });
    try {
      this.lm = await make('GPU');
      this.delegate = 'GPU';
    } catch {
      this.lm = await make('CPU');
      this.delegate = 'CPU';
    }
  }

  /** Rolling processed-frames-per-second over the last 2 s. */
  get fps(): number {
    const n = this.frameTimes.length;
    if (n < 2) return 0;
    return ((n - 1) * 1000) / (this.frameTimes[n - 1] - this.frameTimes[0]);
  }

  process(video: HTMLVideoElement, t: number): FaceFeatures | null {
    if (!this.lm || video.readyState < 2 || !video.videoWidth) return null;
    // MediaPipe needs strictly increasing timestamps; replay time can repeat, so use our own clock.
    const mpT = Math.max(performance.now(), this.lastMpT + 1);
    this.lastMpT = mpT;
    const res = this.lm.detectForVideo(video, mpT);
    const now = performance.now();
    this.frameTimes.push(now);
    while (this.frameTimes.length && this.frameTimes[0] < now - 2000) this.frameTimes.shift();

    const pts = res.faceLandmarks?.[0];
    this.lastLandmarks = pts ?? null;
    if (!pts) {
      return {
        t,
        faceFound: false,
        ear: 0,
        mar: 0,
        yawDeg: 0,
        pitchDeg: 0,
        rollDeg: 0,
        pEyesClosed: null,
        pYawn: null,
      };
    }
    const aspect = video.videoWidth / video.videoHeight;
    const m = res.facialTransformationMatrixes?.[0]?.data;
    const pose = m ? headPoseFromMatrix(m) : { yawDeg: 0, pitchDeg: 0, rollDeg: 0 };
    return {
      t,
      faceFound: true,
      ear: ear(pts, aspect),
      mar: mar(pts, aspect),
      ...pose,
      pEyesClosed: this.eyeModel?.predict(video, video.videoWidth, video.videoHeight, pts, t) ?? null,
      pYawn: null,
      ...(this.collectShape ? { shape: shapeVector(pts, aspect) ?? undefined } : {}),
    };
  }

  close() {
    this.lastLandmarks = null;
    this.lm?.close();
    this.lm = null;
  }
}
