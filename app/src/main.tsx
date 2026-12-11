import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './ui/App';
import '@fontsource-variable/fira-code';
import './index.css';

registerSW({ immediate: true });

// No "Install Sajag" pop-up (Patil, 12 Dec 2026): stop the browser's install banner if it still
// offers one (for example from a manifest cached before this build).
window.addEventListener('beforeinstallprompt', (e) => e.preventDefault());

createRoot(document.getElementById('root')!).render(
  // No StrictMode: its double-mount would open the camera and sensors twice.
  <App />,
);
