//
//  SajagTrueDepthPlugin.swift
//  Sajag: iPhone TrueDepth (ARKit) face tracking for the web app.
//
//  What this sends to JavaScript: numbers only (ARKit blend-shape coefficients, the face pose
//  relative to the camera, tracking flags, ARKit's ambient light estimate, the camera's exposure
//  time and ARKit's image-noise level). It never sends, stores or uploads a camera image, a depth
//  map or an infrared frame. ARKit does not expose the raw Face ID infrared video at all: what it
//  gives apps is its own processed face estimate.
//
//  Low-light helpers (11 Dec evening), both opt-in from JS and neither a detection threshold:
//  - night camera mode: a slower face-tracking video format if the iPhone offers one (each frame
//    may then expose longer, so less sensor noise) and HDR video where supported (iOS 16+);
//  - face light: sets the screen brightness so the screen lights the driver's face; the previous
//    brightness is restored when it is turned off or tracking stops.
//
//  Low light: ARKit face tracking is NOT guaranteed to work in darkness. An Apple engineer on
//  the developer forums states that ARFaceTrackingConfiguration "requires a certain amount of
//  light and does not work in total darkness" (Face ID is a different pipeline). That is why
//  every frame carries `tracked` and `ambientIntensity`: the night test measures what really
//  happens on the device (docs/IPHONE_TRUEDEPTH.md).
//
//  JS name: "SajagTrueDepth" (app/src/native/trueDepth.ts). Registered in SajagBridgeViewController.
//  UNTESTED: written without Xcode (the code was produced on Linux). Build and test on a Mac.
//

import ARKit
import AVFoundation
import Capacitor
import Foundation
import UIKit

@objc(SajagTrueDepthPlugin)
public class SajagTrueDepthPlugin: CAPPlugin, CAPBridgedPlugin, ARSessionDelegate {
    public let identifier = "SajagTrueDepthPlugin"
    public let jsName = "SajagTrueDepth"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "checkSupport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startTracking", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopTracking", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveLog", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setCameraMode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setFaceLight", returnType: CAPPluginReturnPromise),
    ]

    /// Blend shapes forwarded to JS. Only what the fatigue rules use, plus the squint/wide pair
    /// for later study. Each is a coefficient from 0 (neutral) to 1 (maximum movement).
    private static let blendShapeKeys: [(ARFaceAnchor.BlendShapeLocation, String)] = [
        (.eyeBlinkLeft, "eyeBlinkLeft"),
        (.eyeBlinkRight, "eyeBlinkRight"),
        (.eyeSquintLeft, "eyeSquintLeft"),
        (.eyeSquintRight, "eyeSquintRight"),
        (.eyeWideLeft, "eyeWideLeft"),
        (.eyeWideRight, "eyeWideRight"),
        (.jawOpen, "jawOpen"),
        (.mouthClose, "mouthClose"),
        // Gaze down: eyeBlink can rise when the eyes look down (logged to study it).
        (.eyeLookDownLeft, "eyeLookDownLeft"),
        (.eyeLookDownRight, "eyeLookDownRight"),
    ]

    /// All session state is touched only on this serial queue (ARKit delivers delegate calls here).
    private let queue = DispatchQueue(label: "in.sajag.truedepth", qos: .userInteractive)
    private var session: ARSession?
    private var minIntervalS: TimeInterval = 1.0 / 30.0
    private var lastEmitT: TimeInterval = 0
    private var seq: Int = 0
    private var orientation: UIInterfaceOrientation = .portrait
    private var orientationObserver: NSObjectProtocol?
    /// Screen brightness before the face light changed it (main thread only).
    private var savedBrightness: CGFloat?

    // MARK: - JS methods

    @objc func checkSupport(_ call: CAPPluginCall) {
        call.resolve([
            "supported": ARFaceTrackingConfiguration.isSupported,
            "platform": "ios",
            "cameraPermission": Self.cameraPermissionString(),
        ])
    }

    /// Options: { maxRateHz?: number (1–60, default 60), lowLight?: boolean (night camera mode) }.
    /// Resolves with the video format in use once the session is running.
    @objc func startTracking(_ call: CAPPluginCall) {
        guard ARFaceTrackingConfiguration.isSupported else {
            call.reject("TrueDepth face tracking is not supported on this device", "UNSUPPORTED")
            return
        }
        let rate = min(60.0, max(1.0, call.getDouble("maxRateHz") ?? 60.0))
        let lowLight = call.getBool("lowLight") ?? false
        AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
            guard let self = self else { return }
            guard granted else {
                call.reject("Camera permission denied", "PERMISSION_DENIED")
                return
            }
            DispatchQueue.main.async {
                let config = self.startOnMain(rate: rate, lowLight: lowLight)
                call.resolve(Self.formatInfo(config, lowLight: lowLight))
            }
        }
    }

    @objc func stopTracking(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.stopOnMain()
            call.resolve()
        }
    }

    /// Options: { lowLight: boolean }. Switches night camera mode while tracking runs (the session
    /// keeps its face anchor; ARKit may pause for a moment while the camera restarts).
    @objc func setCameraMode(_ call: CAPPluginCall) {
        let lowLight = call.getBool("lowLight") ?? false
        DispatchQueue.main.async {
            let running: ARSession? = self.queue.sync { self.session }
            guard let s = running else {
                call.reject("Tracking is not running", "NOT_RUNNING")
                return
            }
            let config = Self.makeConfiguration(lowLight: lowLight)
            s.run(config, options: [])
            call.resolve(Self.formatInfo(config, lowLight: lowLight))
        }
    }

    /// Options: { brightness: number | null }. 0–1 sets the screen brightness (face light);
    /// null puts back the brightness from before the face light was first turned on.
    @objc func setFaceLight(_ call: CAPPluginCall) {
        let value = call.getDouble("brightness")
        DispatchQueue.main.async {
            self.applyFaceLight(value)
            call.resolve()
        }
    }

    /// Options: { name: string, text: string }. Saves the opt-in night-test log (numbers only)
    /// to the app's Documents folder, visible in the Files app (On My iPhone > Sajag).
    @objc func saveLog(_ call: CAPPluginCall) {
        guard let text = call.getString("text") else {
            call.reject("text is required")
            return
        }
        let raw = call.getString("name") ?? "sajag-truedepth.jsonl"
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_."))
        let name = String(raw.unicodeScalars.filter { allowed.contains($0) }.map(Character.init))
        guard !name.isEmpty, !name.hasPrefix("."),
              let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            call.reject("invalid file name")
            return
        }
        let url = dir.appendingPathComponent(name)
        do {
            try text.write(to: url, atomically: true, encoding: .utf8)
            call.resolve(["path": url.path])
        } catch {
            call.reject("Could not save the log: \(error.localizedDescription)")
        }
    }

    // MARK: - Session

    /// Face-tracking configuration. Night camera mode picks a slower video format when the device
    /// offers one (at 30 fps each frame may expose up to ~33 ms instead of ~17 ms) and allows HDR
    /// video where supported. Whether that helps ARKit's eyelid estimate is measured with the
    /// night-test log, not assumed.
    private static func makeConfiguration(lowLight: Bool) -> ARFaceTrackingConfiguration {
        let config = ARFaceTrackingConfiguration()
        config.maximumNumberOfTrackedFaces = 1
        // Light estimation gives ambientIntensity per frame: the low-light study needs it.
        config.isLightEstimationEnabled = true
        if lowLight {
            let current = config.videoFormat.framesPerSecond
            let slower = ARFaceTrackingConfiguration.supportedVideoFormats
                .filter { $0.framesPerSecond >= 24 && $0.framesPerSecond < current }
                .sorted { a, b in
                    if a.framesPerSecond != b.framesPerSecond { return a.framesPerSecond > b.framesPerSecond }
                    return a.imageResolution.width * a.imageResolution.height
                        > b.imageResolution.width * b.imageResolution.height
                }
            if let format = slower.first { config.videoFormat = format }
            if #available(iOS 16.0, *) {
                if config.videoFormat.isVideoHDRSupported { config.videoHDRAllowed = true }
            }
        }
        return config
    }

    private static func formatInfo(_ config: ARConfiguration, lowLight: Bool) -> [String: Any] {
        var hdr = false
        if #available(iOS 16.0, *) { hdr = config.videoHDRAllowed }
        return [
            "fps": config.videoFormat.framesPerSecond,
            "width": Double(config.videoFormat.imageResolution.width),
            "height": Double(config.videoFormat.imageResolution.height),
            "hdr": hdr,
            "lowLight": lowLight,
        ]
    }

    /// Main thread only.
    private func applyFaceLight(_ value: Double?) {
        guard let screen = bridge?.viewController?.view.window?.windowScene?.screen else { return }
        if let v = value {
            if savedBrightness == nil { savedBrightness = screen.brightness }
            screen.brightness = CGFloat(min(1.0, max(0.0, v)))
        } else if let saved = savedBrightness {
            screen.brightness = saved
            savedBrightness = nil
        }
    }

    @discardableResult
    private func startOnMain(rate: Double, lowLight: Bool) -> ARFaceTrackingConfiguration {
        stopOnMain()
        let config = Self.makeConfiguration(lowLight: lowLight)

        let s = ARSession()
        s.delegate = self
        s.delegateQueue = queue
        let o = currentOrientation()
        queue.sync {
            self.minIntervalS = 1.0 / rate
            self.lastEmitT = 0
            self.seq = 0
            self.orientation = o
            self.session = s
        }
        orientationObserver = NotificationCenter.default.addObserver(
            forName: UIDevice.orientationDidChangeNotification, object: nil, queue: .main
        ) { [weak self] _ in
            guard let self = self else { return }
            let o = self.currentOrientation()
            self.queue.async { self.orientation = o }
        }
        UIApplication.shared.isIdleTimerDisabled = true
        s.run(config, options: [.resetTracking, .removeExistingAnchors])
        return config
    }

    private func stopOnMain() {
        if let obs = orientationObserver {
            NotificationCenter.default.removeObserver(obs)
            orientationObserver = nil
        }
        let s: ARSession? = queue.sync {
            let old = self.session
            self.session = nil
            return old
        }
        s?.pause()
        applyFaceLight(nil)
        UIApplication.shared.isIdleTimerDisabled = false
    }

    /// Must be called on the main thread.
    private func currentOrientation() -> UIInterfaceOrientation {
        let o = bridge?.viewController?.view.window?.windowScene?.interfaceOrientation ?? .portrait
        return o == .unknown ? .portrait : o
    }

    // MARK: - ARSessionDelegate (runs on `queue`)

    public func session(_ session: ARSession, didUpdate frame: ARFrame) {
        guard session === self.session else { return }
        let ts = frame.timestamp
        if lastEmitT > 0 && ts - lastEmitT < minIntervalS * 0.9 { return }
        lastEmitT = ts
        seq += 1

        var payload: [String: Any] = [
            // Seconds on the system uptime clock (same clock as CACurrentMediaTime()).
            "timestamp": ts,
            "seq": seq,
            "cameraTracking": Self.trackingString(frame.camera.trackingState),
        ]
        if let light = frame.lightEstimate {
            payload["ambientIntensity"] = Double(light.ambientIntensity)
            payload["ambientColorTemperature"] = Double(light.ambientColorTemperature)
        } else {
            payload["ambientIntensity"] = NSNull()
            payload["ambientColorTemperature"] = NSNull()
        }
        // Camera state for the low-light study and the night camera "auto" decision.
        payload["exposureMs"] = frame.camera.exposureDuration * 1000.0
        payload["grain"] = Double(frame.cameraGrainIntensity)

        let face = frame.anchors.compactMap { $0 as? ARFaceAnchor }.first
        if let face = face, face.isTracked {
            var shapes: [String: Double] = [:]
            for (key, name) in Self.blendShapeKeys {
                shapes[name] = face.blendShapes[key]?.doubleValue ?? 0
            }
            // Face pose in camera space for the current interface orientation:
            // x right on screen, y up on screen, z towards the viewer.
            let view = frame.camera.viewMatrix(for: orientation)
            let rel = simd_mul(view, face.transform)
            payload["tracked"] = true
            payload["blendShapes"] = shapes
            payload["faceTransform"] = Self.columnMajor(rel)
        } else {
            payload["tracked"] = false
            payload["blendShapes"] = NSNull()
            payload["faceTransform"] = NSNull()
        }
        notifyListeners("faceMetrics", data: payload)
    }

    public func session(_ session: ARSession, didFailWithError error: Error) {
        notifyListeners("trackingStatus", data: ["status": "failed", "message": error.localizedDescription])
    }

    public func sessionWasInterrupted(_ session: ARSession) {
        notifyListeners("trackingStatus", data: ["status": "interrupted"])
    }

    public func sessionInterruptionEnded(_ session: ARSession) {
        notifyListeners("trackingStatus", data: ["status": "resumed"])
    }

    // MARK: - Helpers

    private static func columnMajor(_ m: simd_float4x4) -> [Double] {
        let c = [m.columns.0, m.columns.1, m.columns.2, m.columns.3]
        return c.flatMap { [Double($0.x), Double($0.y), Double($0.z), Double($0.w)] }
    }

    private static func trackingString(_ s: ARCamera.TrackingState) -> String {
        switch s {
        case .normal: return "normal"
        case .notAvailable: return "notAvailable"
        case .limited(let reason):
            switch reason {
            case .initializing: return "limited:initializing"
            case .excessiveMotion: return "limited:excessiveMotion"
            case .insufficientFeatures: return "limited:insufficientFeatures"
            case .relocalizing: return "limited:relocalizing"
            @unknown default: return "limited:unknown"
            }
        }
    }

    private static func cameraPermissionString() -> String {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return "granted"
        case .denied, .restricted: return "denied"
        case .notDetermined: return "prompt"
        @unknown default: return "prompt"
        }
    }
}
