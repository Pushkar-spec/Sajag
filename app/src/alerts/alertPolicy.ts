/**
 * Adaptive Alert Delivery policy (spec §7). Chooses HOW an alert is delivered for a level the
 * ladder has already decided. It can never return a different level, and preferences can only
 * shape L1. L2 (alarm), L3 (rest) and L4 (SOS countdown) keep their existing, mandatory
 * high-salience delivery whatever the preferences say.
 *
 * Pure: no audio, DOM or storage. If it throws, safeDelivery() returns the conservative default
 * (every channel the existing app uses for that level).
 */
import { intelligenceConfig } from '../config/intelligence';
import type { AlertChannel, AlertLevel, Language } from '../types';

const A = intelligenceConfig.adaptiveAlerts;

export interface AlertCapabilities {
  audio: boolean;
  vibration: boolean;
  screen: boolean;
}

export interface AlertPolicyInput {
  riskLevel: AlertLevel;
  riskReasons: string[];
  language: Language;
  capabilities: AlertCapabilities;
  preferences: { l1VoiceEnabled: boolean; l1HapticEnabled: boolean };
  activeAlertId: string | null;
  policyVersion: string;
  /** The prompt the existing Alert Manager would say for this alert. */
  promptKey: string;
}

export interface AlertPolicyOutput {
  channels: AlertChannel[];
  promptKey: string;
  repeatAfterMs: number | null;
  mandatory: boolean;
  fallbackChannels: AlertChannel[];
  policyVersion: string;
}

/** What the existing app does per level (the conservative default and the L2+ contract). */
export function conservativeDelivery(level: AlertLevel, promptKey: string): AlertPolicyOutput {
  const base = { promptKey, policyVersion: A.policyVersion };
  switch (level) {
    case 0:
      return { ...base, channels: ['visual'], repeatAfterMs: null, mandatory: false, fallbackChannels: [] };
    case 1:
      return {
        ...base,
        channels: ['visual', 'beep', 'voice'],
        repeatAfterMs: A.l1RepeatCooldownMs,
        mandatory: false,
        fallbackChannels: ['vibration'],
      };
    case 2:
      return {
        ...base,
        channels: ['visual', 'beep', 'voice', 'vibration'],
        repeatAfterMs: null,
        mandatory: true,
        fallbackChannels: [],
      };
    case 3:
      return {
        ...base,
        channels: ['visual', 'beep', 'voice', 'vibration', 'rest_prompt'],
        repeatAfterMs: null,
        mandatory: true,
        fallbackChannels: [],
      };
    case 4:
      return {
        ...base,
        channels: ['visual', 'beep', 'voice', 'vibration', 'sos'],
        repeatAfterMs: null,
        mandatory: true,
        fallbackChannels: [],
      };
  }
}

export function selectDelivery(i: AlertPolicyInput): AlertPolicyOutput {
  const def = conservativeDelivery(i.riskLevel, i.promptKey);
  // L0 and L2+: preferences never apply (D-09). Return the existing behaviour unchanged.
  if (i.riskLevel !== 1 || !A.channelPreferenceCanAffectL1) return def;

  const want = new Set<AlertChannel>(['visual', 'beep']);
  if (i.preferences.l1VoiceEnabled) want.add('voice');
  if (i.preferences.l1HapticEnabled) want.add('vibration');
  const can = (c: AlertChannel) =>
    c === 'visual'
      ? i.capabilities.screen
      : c === 'vibration'
        ? i.capabilities.vibration
        : i.capabilities.audio;
  let channels = [...want].filter(can);
  // Never let a soft alert go silent: with no audio, vibrate; with nothing at all, keep visual.
  if (!channels.some((c) => c === 'beep' || c === 'voice' || c === 'vibration') && i.capabilities.vibration)
    channels.push('vibration');
  if (channels.length === 0) channels = ['visual'];
  const fallbackChannels = (['vibration', 'visual'] as AlertChannel[]).filter(
    (c) => can(c) && !channels.includes(c),
  );
  return { ...def, channels, fallbackChannels };
}

/** selectDelivery with the spec §7.9 failure rule: any error → conservative default for the level. */
export function safeDelivery(i: AlertPolicyInput): AlertPolicyOutput & { failed: boolean } {
  try {
    return { ...selectDelivery(i), failed: false };
  } catch {
    return { ...conservativeDelivery(i.riskLevel, i.promptKey), failed: true };
  }
}
