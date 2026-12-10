/**
 * Capacitor wraps the same Vite build (dist/) in a native iOS shell so the app can use the
 * iPhone TrueDepth face tracker (ios/App/App/SajagTrueDepthPlugin.swift). The web/PWA build and
 * the Vercel deploy do not use this file. See docs/IPHONE_TRUEDEPTH.md.
 */
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'in.sajag.app',
  appName: 'Sajag',
  webDir: 'dist',
  ios: {
    // The drive screen is full screen; keep the web view under the status bar like the PWA.
    contentInset: 'never',
  },
};

export default config;
