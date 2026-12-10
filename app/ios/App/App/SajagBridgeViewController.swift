//
//  SajagBridgeViewController.swift
//  Registers Sajag's in-app Capacitor plugins (Capacitor docs: "Custom Native iOS Code").
//  Must never contain detection logic: it only wires plugins into the bridge.
//

import Capacitor
import UIKit

class SajagBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(SajagTrueDepthPlugin())
    }
}
