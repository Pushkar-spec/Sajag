/**
 * What this device can do for an alert right now (spec §7.3, 7.9). Best effort: browsers do
 * not expose system volume or Do Not Disturb, so "audio" only means "Sajag can play sound".
 */
import type { AlertCapabilities } from './alertPolicy';

export function detectCapabilities(ctx: AudioContext | null): AlertCapabilities {
  const hasNavigator = typeof navigator !== 'undefined';
  const hasTts = typeof window !== 'undefined' && 'speechSynthesis' in window;
  return {
    audio: (ctx != null && ctx.state !== 'closed') || hasTts,
    vibration: hasNavigator && 'vibrate' in navigator,
    screen: typeof document !== 'undefined' && document.visibilityState === 'visible',
  };
}
