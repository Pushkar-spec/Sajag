# iPhone TrueDepth face tracking (experimental, branch `feature/iphone-truedepth-integration`)

**Status (10 Dec 2026): written and unit-tested in the web layer only. The Swift code has not been
compiled or run yet** (it was written without Xcode). Build and test it on a Mac and an iPhone using
the steps in §7 before showing it to anyone.

## 1. Why, and what it is not

Camera fatigue detection (MediaPipe on the front camera) fails at night because the driver's face
is not lit. iPhones with Face ID have a TrueDepth camera (an infrared dot projector, an infrared
camera and a flood illuminator), and Apple's ARKit offers face tracking on it.

What ARKit gives an app, and what it does not:

* It gives **ARKit's own processed face estimate**: 52 blend-shape coefficients (for example
  `eyeBlinkLeft`, `jawOpen`, each 0 = neutral to 1 = maximum movement), the face pose and a face mesh.
* It does **not** give the raw Face ID infrared video. Sajag never receives infrared images, and
  the blend-shape numbers are not infrared images and must not be described as such.
* **It is not guaranteed to work in the dark.** Face ID works in darkness, but ARKit face tracking
  is a different pipeline. An Apple engineer's accepted answer on the Apple Developer Forums says
  `ARFaceTrackingConfiguration` "requires a certain amount of light and does not work in total
  darkness" ([thread 815430](https://developer.apple.com/forums/thread/815430)). Apple does not
  publish how much light it needs. So the night benefit is a **hypothesis to measure** (§6), not a
  feature to claim.

## 2. Architecture: Capacitor, the least disruptive option

Capacitor was **not** in the repo. It was added because it wraps the **same** Vite build (`dist/`)
in a native iOS shell, so every screen, detector, fusion rule and alert stays one codebase:

* `app/capacitor.config.ts`, `app/ios/` (Capacitor 8, Swift Package Manager project).
* The PWA, the Vercel deploy and Android are unchanged: `@capacitor/core` is inert in a browser,
  and the TrueDepth option is only shown when the plugin reports support.
* A separate companion iOS app talking to the backend was not needed: the backend never sees face
  data anyway (privacy rule), and two apps would duplicate the whole detection pipeline.
* Capacitor 8 (not 9) was chosen on purpose: Capacitor 9 needs Xcode 27 and Node 24; Capacitor 8
  needs Xcode 26+ and Node 22 (the repo's CI version) and iOS 15+.

```
ARKit (TrueDepth) ─► SajagTrueDepthPlugin.swift ─► "faceMetrics" event (numbers, ~30 Hz)
                                                       │
                     native/trueDepth.ts (bridge) ◄────┘
                                │
                     sources/TrueDepthSource.ts ── motion + GPS from LiveSource(camera: false)
                                │  'face' samples (FaceFeatures, source = 'truedepth')
                     engine/DriveSession.ts ─► calibration (+2 guided steps) ─► Engine
                                                   │
                     pipeline/face/episodes.ts (same temporal rules) ─► fusion ─► alert ladder
```

ARKit and the web camera cannot use the front camera at the same time, so a trip uses **either**
the camera path **or** TrueDepth (Settings › Face sensor, iOS app only; default Camera).

### Plugin API (`SajagTrueDepth`)

| Method / event | What it does |
| :--- | :--- |
| `checkSupport()` | `{ supported, platform, cameraPermission }`; `supported` is `ARFaceTrackingConfiguration.isSupported`. |
| `startTracking({ maxRateHz })` | Asks camera permission, runs `ARFaceTrackingConfiguration` (1 face, light estimation on). |
| `stopTracking()` | Pauses and releases the AR session. |
| `addListener('faceMetrics', fn)` | One event per frame (default 30 Hz): `timestamp`, `tracked`, 8 blend shapes, 4×4 face pose relative to the camera, `ambientIntensity`. |
| `addListener('trackingStatus', fn)` | `failed` / `interrupted` / `resumed`. |
| `saveLog({ name, text })` | Saves the opt-in night-test log to the app's Documents folder (Files app). Added for §6. |

No image, depth map or mesh crosses the bridge.

## 3. The existing AI models: what connects and what stays separate

Checked in the repo (`ml/artifacts/models/manifest.json`, `pipeline/face/EyeStateModel.ts`):

| Model | Input | With TrueDepth |
| :--- | :--- | :--- |
| Eye-state MobileNetV2 (`eye_state`) | 64×64×3 eye crops cut from the RGB camera frame | **Not connected.** Blend shapes are not images; no adapter can honestly turn them into crops. On TrueDepth trips the model is not loaded and `pEyesClosed` is `null`. |
| Driving-events 1D-CNN (`driving_events`) | 100×6 windows of vehicle-frame acceleration + rotation | **Unaffected.** It reads motion data, which TrueDepth trips still collect. |
| Rule-based face detector (`episodes.ts`) | per-frame eye-closed / yawning decision + head pose | **Connected through a defined interface** (below). |

The interface is `FaceFeatures` with `source: 'truedepth'`: `eyeClosure` (mean of `eyeBlinkLeft`
and `eyeBlinkRight`) and `jawOpen` carry the ARKit coefficients, the pose comes from ARKit's face
transform, and `ear` / `mar` are `NaN` because they were not measured. `episodes.ts` picks the
decision rule by source: EAR / MAR rules for the camera, the driver's TrueDepth cut-offs for ARKit.

## 4. Thresholds: what is reused, what is new, what is not validated

Reused unchanged from `config/thresholds.ts` (same temporal rules for both sources): long blink
1 s, microsleep 2 s, closure re-open 300 ms, PERCLOS 60 s window (needs 30 s of history), yawn hold
2 s, head nod 15° within 2 s, look-away 30° / 25° for 2 s, head-drop rules, episode window 5 min,
every fusion weight and alert level.

New (`TD_*`), because the camera's EAR / MAR cut-offs are on a different scale:

* **Eye closed** when `eyeClosure ≥ open + 0.8 × (closed − open)`, where `open` and `closed` are
  this driver's own levels from calibration. 0.8 is the standard PERCLOS "P80" definition (eyelid
  at least 80 % closed). It is a definition, **not a value validated on ARKit data**.
* **Yawning** when `jawOpen ≥ neutral + 0.5 × (wide − neutral)`: the midpoint between the driver's
  relaxed jaw and a deliberate wide-open mouth. **Provisional**; the 2 s hold still applies.
* Calibration fails (and asks to repeat) if the closed-eye level is not above the upper quartile
  of the look-ahead frames. If only the mouth step fails, the trip runs without TrueDepth yawn
  detection and says so.
* **Low-light conditioning (added 11 Dec after the first device test).** In dim light ARKit kept
  tracking but its eyeBlink values were noisy and drifted, so the fixed cut-off misfired. The eye
  decision (`pipeline/face/tdEye.ts`) now uses: a 3-frame median (removes one-frame spikes); an
  open level that follows the light (30 s rolling median of tracked frames, updated every second,
  allowed to rise at most halfway towards the closed level so a drowsy driver's long closures can
  never hide themselves); hysteresis (closed at P80, open again only below 50 % of the span); and
  60 Hz ARKit events. On simulated noise (open eye 0.35 ± 0.15 with spikes) false closure starts
  fell from ~57 / min to < 1 / min, and a real 2.5 s closure is still a microsleep. That is a
  simulation, not device data: confirm with a night-test log. The closed level still comes from
  calibration, so **calibrate in the same light as the drive** (every trip calibrates anew).
* `TD_PITCH_SIGN = −1` makes looking down negative, derived from ARKit's axes. Verify it on the
  device (nod and check the debug panel's pitch goes negative).

**TrueDepth calibration** = the usual 10 s look-ahead + "close your eyes" (5 s) + "open your mouth
wide, like a yawn" (5 s). Each guided step ignores its first 2.5 s (spoken instruction and reaction).

None of this is a validated medical or safety measurement. It is a driver-alertness aid.

## 5. Temporal measurements (`episodes.ts` › `temporalMetrics`)

Computed for **both** sources from the same detector state, shown in the **Face monitor** card on
the drive screen (open by default on TrueDepth trips, one tap away on camera trips; no other screen
changed) and in the debug panel:

| Measurement | Definition |
| :--- | :--- |
| Eye closure duration | current closure (ms), mean closure in the last 60 s, longest in the last 5 min |
| Blink frequency | closures that ended in the last 60 s, per minute (null until 30 s of face history) |
| PERCLOS | share of face frames with eyes closed in the last 60 s |
| Yawning duration | current yawn (ms), number and mean duration of yawns in the last 5 min |
| Head nodding frequency | nods per minute over the last 5 min |

Blink frequency is **reported, not scored**: the repo has no validated blink-rate threshold, so it
does not change the fatigue score. The score still uses PERCLOS, long blinks, yawns and nods only.

## 6. Low-light investigation (do this before any night claim)

Never test while driving. Do it parked, engine off or as a passenger, with someone else present.

1. Build and install (§7). Settings › Face sensor › iPhone TrueDepth. Turn on the debug panel.
2. Start a drive, finish calibration in normal light, then tap **Night-test log**.
3. Go through the conditions, tapping the matching marker each time and holding ~60 s each:
   *Lights on* → *Dim* → *Cabin dark* (night, street light only) → *Pitch dark* (garage, lights off)
   → *Headlight glare* (a torch swept across the face). In each, do 10 deliberate blinks and one
   *Eyes closed test* of about 3 s, and count them yourself.
4. Tap **Save night-test log**. The JSONL file is in Files › On My iPhone › Sajag. Each line is
   `{t, tracked, eye, jaw, yaw, pitch, roll, ambient}` or a `{t, mark}` marker. Numbers only.
5. For each condition report: share of frames with `tracked: true`, ARKit `ambient` range, blinks
   detected vs counted, and whether the 3 s closure became a microsleep. Optionally note a lux
   reading from a light-meter app on a second phone.

What the result means for the pitch: if tracking drops out in *Cabin dark* / *Pitch dark*, say so
plainly; the honest fallback is the existing "I can't see your face" warning, plus a small infrared
light (parked idea, see project notes) or a dim cabin light.

## 7. Build and test on an iPhone

**No Mac (Windows):** GitHub Actions builds an unsigned `.ipa` (`.github/workflows/ios-build.yml`),
and Sideloadly on Windows signs it with your free Apple ID and installs it. Step by step, including
the 7-day limit: [`IOS_SIDELOAD_WINDOWS.md`](IOS_SIDELOAD_WINDOWS.md). Then use the on-iPhone checks
at the end of this section.

**With a Mac:**

Needs: a Mac with **Xcode 26 or later**, Node 22+, an iPhone with Face ID (iPhone X or later, not SE)
on iOS 15+, a USB cable, and an Apple ID (a free one works for 7-day installs on your own phone).

```bash
git checkout feature/iphone-truedepth-integration   # or: git clone /path/to/sajag-truedepth.bundle
cd app
npm ci                    # also downloads the face / eye models into public/
npm run build             # web build into dist/
npx cap sync ios          # copies dist/ into the iOS app and resolves Swift packages
npx cap open ios          # opens ios/App/App.xcodeproj in Xcode
```

In Xcode:

1. Select the **App** target › *Signing & Capabilities* › tick *Automatically manage signing*,
   pick your team (your Apple ID), and change the bundle id if `in.sajag.app` is taken
   (for example `in.sajag.app.patil`).
2. Pick your iPhone as the run destination and press Run. First time only, on the iPhone:
   Settings › General › VPN & Device Management › trust your developer certificate, and
   Settings › Privacy & Security › Developer Mode › On.
3. If the build fails, the likely places are `SajagTrueDepthPlugin.swift` and
   `SajagBridgeViewController.swift` (never compiled before). Fix there; nothing else is native.

On the iPhone (parked):

| Check | Expected |
| :--- | :--- |
| Settings shows **Face sensor** | Only in the iOS app on a Face ID iPhone |
| Camera mode drive | Works exactly as the PWA (regression check) |
| TrueDepth drive: calibration | 10 s look ahead, then the voice asks to close the eyes, then to open the mouth wide |
| Face monitor card (drive screen) | Blinks / min, PERCLOS and the rest show `--` at first, then fill in after ~30 s; *Face tracked* ~100 % in normal light |
| Debug panel | `blink` near 0 with eyes open and near 1 closed; `jaw` rises when the mouth opens; `tracked` ~100 % in normal light |
| Nod down | `pitch` goes **negative** (if positive, flip `TD_PITCH_SIGN`) |
| Close eyes 3 s (simulated speed 30 km/h) | Microsleep alarm, same as camera mode |
| Hold a yawn 3 s | "Yawning" reason |
| Phone face down / hand over camera | "Can't see your face" warning |
| Night test | §6 |

Then fill in the results here (date, iPhone model, iOS version, numbers per condition).

## 8. Known limits and open items

* Swift code untested; `viewMatrix(for:)` orientation handling assumes the app stays portrait (it is
  locked to portrait in `Info.plist`).
* `eyeBlinkLeft/Right` behaviour with glasses, sunglasses and different eye shapes is unknown.
* Cut-offs are per driver and not validated on recorded drives; replay mode does not record
  TrueDepth data yet (the night-test log is the first step towards that).
* Hindi calibration prompts are drafts for a native speaker to check; Kannada falls back to English.
* Inside the iOS app the web files are bundled with the app, so the PWA service worker is not needed
  (iOS web views may not run it; `registerSW` then does nothing).
