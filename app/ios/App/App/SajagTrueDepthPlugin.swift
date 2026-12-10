//
//  SajagTrueDepthPlugin.swift
//  Sajag: iPhone TrueDepth (ARKit) face tracking for the web app.
//
//  What this sends to JavaScript: numbers only (ARKit blend-shape coefficients, the face pose
//  relative to the camera, tracking flags and ARKit's ambient light estimate). It never sends,
//  stores or uploads a camera image, a depth map or an infrared frame. ARKit does not expose the
//  raw Face ID infrared video at all: what it gives apps is its own processed face estimate.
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
    ]

    /// All session state is touched only on this serial queue (ARKit delivers delegate calls here).
    private let queue = DispatchQueue(label: "in.sajag.truedepth", qos: .userInteractive)
    private var session: ARSession?
    private var minIntervalS: TimeInterval = 1.0 / 30.0
    private var lastEmitT: TimeInterval = 0
    private var seq: Int = 0
    private var orientation: UIInterfaceOrientation = .portrait
    private var orientationObserver: NSObjectProtocol?

    // MARK: - JS methods

    @objc func checkSupport(_ call: CAPPluginCall) {
        call.resolve([
            "supported": ARFaceTrackingConfiguration.isSupported,
            "platform": "ios",
            "cameraPermission": Self.cameraPermissionString(),
        ])
    }

    /// Options: { maxRateHz?: number } (1–60, default 30). Resolves once the session is running.
    @objc func startTracking(_ call: CAPPluginCall) {
        guard ARFaceTrackingConfiguration.isSupported else {
            call.reject("TrueDepth face tracking is not supported on this device", "UNSUPPORTED")
            return
        }
        let rate = min(60.0, max(1.0, call.getDouble("maxRateHz") ?? 30.0))
        AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
            guard let self = self else { return }
            guard granted else {
                call.reject("Camera permission denied", "PERMISSION_DENIED")
                return
            }
            DispatchQueue.main.async {
                self.startOnMain(rate: rate)
                call.resolve()
            }
        }
    }

    @objc func stopTracking(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.stopOnMain()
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

    private func startOnMain(rate: Double) {
        stopOnMain()
        let config = ARFaceTrackingConfiguration()
        config.maximumNumberOfTrackedFaces = 1
        // Light estimation gives ambientIntensity per frame: the low-light study needs it.
        config.isLightEstimationEnabled = true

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
