# Sajag driver app (PWA)

React 18 + TypeScript + Vite PWA that runs on the driver's phone. All camera and sensor
processing happens on the device; see `../AGENTS.md` for the rules this code follows.

```bash
npm install          # also downloads the MediaPipe face model into public/models (postinstall)
npm run dev          # https://<your-LAN-IP>:5173 with a self-signed cert; open it on the phone
npm test             # unit tests (detectors, fusion, alert ladder, engine)
npm run lint && npm run typecheck
npm run build        # production build in dist/ (deploy to any HTTPS static host)
```

On the phone: accept the certificate warning (dev only), allow camera, motion and location,
mount the phone upright facing you, tap **Start drive**. Settings has a debug panel (EAR, MAR,
head pose, g-forces, fps) for the Go/No-Go check, and a *simulated speed* switch for parked demos.

| Folder | What lives there |
| :-- | :-- |
| `src/sources/` | `LiveSource`, `ReplaySource`, `SessionRecorder`, `SampleBus` |
| `src/pipeline/face/` | EAR / MAR / head pose, episode detector, MediaPipe `FaceTracker` |
| `src/pipeline/motion/` | gravity axis fix, low-pass filter, brake / accel / turn / swerve rules |
| `src/pipeline/speed/` | OSM speed-limit lookup + cache, speeding detector |
| `src/calibration/` | 10 s personal baseline with quality gates |
| `src/fusion/` | Fatigue score, Driving score, Driver Risk Score, trip safety score |
| `src/alerts/` | Alert ladder (pure state machine) and Alert Manager (sound, vibration, voice) |
| `src/engine/` | `Engine` (wires detectors + fusion + ladder), `DriveSession` (one trip) |
| `src/sync/` | IndexedDB stores |
| `src/config/` | `thresholds.ts` (every tunable number), voice prompt text |
| `src/ui/` | Screens: onboarding, home, calibrate/drive, replay, summary |
| `src/native/` | Bridge to the iOS app's native plugin (iPhone TrueDepth face tracking) |
| `ios/` | Capacitor 8 iOS shell for the same build, with `SajagTrueDepthPlugin.swift` (experimental) |

## iOS app with iPhone TrueDepth (experimental)

`npm run build && npx cap sync ios && npx cap open ios` on a Mac with Xcode 26+. Without a Mac:
the `iOS build (unsigned IPA)` GitHub Actions workflow + Sideloadly on Windows
([`docs/IOS_SIDELOAD_WINDOWS.md`](../docs/IOS_SIDELOAD_WINDOWS.md)). The PWA, Android
and the Vercel deploy are unaffected. Design, limits (it is not guaranteed to work in total
darkness) and the device test plan: [`docs/IPHONE_TRUEDEPTH.md`](../docs/IPHONE_TRUEDEPTH.md).
