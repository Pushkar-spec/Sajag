import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { VitePWA } from 'vite-plugin-pwa';

// HTTPS is required for camera + motion sensors on phones. `npm run dev` serves a
// self-signed certificate on the LAN so a phone on the same Wi-Fi can open it.
export default defineConfig({
  plugins: [
    react(),
    basicSsl(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      // No web app manifest (Patil, 12 Dec 2026): the browser must not suggest "Install Sajag".
      // The service worker stays, so the app and its models still work offline after one visit.
      manifest: false,
      workbox: {
        // Precache the face and eye models and the WASM runtime too, so the app works offline
        // after one visit.
        globPatterns: [
          '**/*.{js,css,html,svg,mp3,wav,task}',
          'mediapipe-wasm/vision_wasm_internal.wasm',
          'models/eye_state/*.{json,bin}',
          'models/face_recognition/*',
        ],
        globIgnores: ['**/vision_wasm_module_internal.*'],
        maximumFileSizeToCacheInBytes: 20 * 1024 * 1024,
        runtimeCaching: [
          {
            urlPattern: ({ url }) =>
              url.pathname.startsWith('/models/') || url.pathname.startsWith('/mediapipe-wasm/'),
            handler: 'CacheFirst',
            options: { cacheName: 'sajag-models', expiration: { maxEntries: 20 } },
          },
        ],
      },
    }),
  ],
  build: {
    // TensorFlow.js (~810 kB) is its own lazily loaded chunk (pipeline/face/tfjsRuntime.ts).
    chunkSizeWarningLimit: 900,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  },
});
