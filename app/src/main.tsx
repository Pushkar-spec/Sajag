import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './ui/App';
import '@fontsource-variable/fira-code';
import './index.css';

registerSW({ immediate: true });

createRoot(document.getElementById('root')!).render(
  // No StrictMode: its double-mount would open the camera and sensors twice.
  <App />,
);
