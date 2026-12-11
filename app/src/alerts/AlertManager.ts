/**
 * Alert Manager: the ONLY module that makes noise, vibrates or triggers an SOS
 * (AGENTS.md §3B). Turns ladder actions into a soft beep, a loud alarm with vibration,
 * voice prompts and the SOS hand-off. Never decides levels itself.
 */
import { VOICE_REPEAT_COOLDOWN_MS } from '../config/thresholds';
import { intelligenceConfig } from '../config/intelligence';
import { promptText, type PromptKey } from '../config/i18n';
import { uuid } from '../lib/math';
import type { LadderAction } from './ladder';
import { detectCapabilities } from './alertCapabilities';
import { AlertDeliveryLog } from './alertHistory';
import { conservativeDelivery, safeDelivery, type AlertPolicyOutput } from './alertPolicy';
import type { AlertLevel, EventType, Language, RiskState } from '../types';

const DROWSY: EventType[] = ['microsleep', 'long_blink', 'yawn', 'head_nod'];
const DISTRACTED: EventType[] = ['look_away', 'face_lost'];
const HARSH: EventType[] = ['harsh_brake', 'rapid_accel', 'sharp_turn', 'swerve'];

export function l1PromptFor(reasons: EventType[], fatigue: number, driving: number): PromptKey {
  if (reasons.includes('face_lost') && !reasons.includes('look_away')) return 'face_missing';
  if (reasons.some((r) => DISTRACTED.includes(r))) return 'l1_distracted';
  if (reasons.some((r) => DROWSY.includes(r))) return 'l1_drowsy';
  if (reasons.includes('speeding') && !reasons.some((r) => HARSH.includes(r))) return 'l1_speeding';
  if (reasons.some((r) => HARSH.includes(r))) return 'l1_harsh';
  return fatigue >= driving ? 'l1_drowsy' : 'l1_harsh';
}

let sharedCtx: AudioContext | null = null;
/** Fallback siren as a plain audio element, used when Web Audio is not running at alarm time. */
let sirenEl: HTMLAudioElement | null = null;

/** A 2 s two-tone siren as a WAV blob URL (same sound as the Web Audio siren, no network). */
function sirenWavUrl(): string {
  const rate = 22050;
  const n = rate * 2;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, x: string) => [...x].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, n * 2, true);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const f = 900 + 300 * Math.sin(2 * Math.PI * 2.5 * t);
    phase += (2 * Math.PI * f) / rate;
    v.setInt16(44 + i * 2, (Math.sin(phase) >= 0 ? 1 : -1) * 0.5 * 32767, true);
  }
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

/** Call inside a user tap (Start drive / Start replay) so alarms can play later without a gesture. */
export function primeAudio() {
  // iOS 17+: play Web Audio even when the ringer switch is on silent (a safety alarm must be heard).
  const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
  if (session) {
    try {
      session.type = 'playback';
    } catch {
      /* not supported */
    }
  }
  const AC =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!sharedCtx && AC) sharedCtx = new AC();
  void sharedCtx?.resume();
  if (!sirenEl && typeof Audio !== 'undefined' && typeof URL.createObjectURL === 'function') {
    try {
      sirenEl = new Audio(sirenWavUrl());
      sirenEl.loop = true;
      // Unlock the element inside the gesture so it may play later without one.
      sirenEl.muted = true;
      void sirenEl.play().then(
        () => {
          sirenEl?.pause();
          if (sirenEl) {
            sirenEl.muted = false;
            sirenEl.currentTime = 0;
          }
        },
        () => {
          if (sirenEl) sirenEl.muted = false;
        },
      );
    } catch {
      sirenEl = null;
    }
  }
  if ('speechSynthesis' in window) {
    speechSynthesis.getVoices();
    // An empty utterance inside the gesture unlocks speech on iOS / some Android builds.
    speechSynthesis.speak(new SpeechSynthesisUtterance(''));
  }
}

export interface AlertManagerOptions {
  language: Language;
  onSos: (state: RiskState) => void;
  /**
   * Adaptive delivery (docs/ADVANCED_INTELLIGENCE.md §4). Absent or disabled: the existing
   * behaviour, unchanged. Preferences only ever shape L1 and the trend prompt; L2+ is mandatory.
   */
  adaptive?: { enabled: boolean; l1Voice: boolean; l1Haptic: boolean };
}

export class AlertManager {
  private ctx: AudioContext | null = null;
  private alarmNodes: { osc: OscillatorNode; gain: GainNode; lfo: OscillatorNode } | null = null;
  private vibrateTimer: ReturnType<typeof setInterval> | null = null;
  private sirenFallback = false;
  private lastSpoken = new Map<PromptKey, number>();
  private audioOk = new Map<string, boolean>();
  muted = false;
  /** Delivery records (adaptive delivery only; kept on the phone). */
  readonly log = new AlertDeliveryLog(uuid, intelligenceConfig.adaptiveAlerts.policyVersion);
  /** How many times the policy failed and the conservative default was used. */
  policyFallbacks = 0;
  lastDelivery: AlertPolicyOutput | null = null;

  constructor(private opts: AlertManagerOptions) {}

  private get adaptive() {
    return !!this.opts.adaptive?.enabled;
  }

  /** Channels for a soft (L1-style) cue: the policy when adaptive delivery is on, else the existing beep + voice. */
  private softDelivery(level: AlertLevel, promptKey: PromptKey, reasons: string[]): AlertPolicyOutput {
    if (!this.adaptive) return conservativeDelivery(level, promptKey);
    const out = safeDelivery({
      riskLevel: level,
      riskReasons: reasons,
      language: this.opts.language,
      capabilities: detectCapabilities(this.ctx),
      preferences: {
        l1VoiceEnabled: this.opts.adaptive?.l1Voice !== false,
        l1HapticEnabled: !!this.opts.adaptive?.l1Haptic,
      },
      activeAlertId: this.log.activeAlertId,
      policyVersion: intelligenceConfig.adaptiveAlerts.policyVersion,
      promptKey,
    });
    if (out.failed) this.policyFallbacks += 1;
    this.lastDelivery = out;
    return out;
  }

  /** Plays a soft cue on the chosen channels. */
  private deliverSoft(d: AlertPolicyOutput, key: PromptKey, force: boolean) {
    if (d.channels.includes('beep')) this.beep();
    if (d.channels.includes('vibration') && 'vibrate' in navigator) navigator.vibrate([200, 100, 200]);
    if (d.channels.includes('voice')) this.say(key, force);
  }

  setLanguage(lang: Language) {
    this.opts = { ...this.opts, language: lang };
  }

  /** Must be called from a user gesture (Start button) so audio may play later. */
  unlock() {
    if (!sharedCtx) primeAudio();
    this.ctx = sharedCtx;
    void this.ctx?.resume();
  }

  handle(a: LadderAction, state: RiskState) {
    switch (a.kind) {
      case 'raise':
        if (a.level === 1 && state.reasons.includes('microsleep')) {
          // Eyes shut ≥ 2 s but no siren allowed (parked): never only a soft beep or a muted voice.
          this.wakeCue();
          if (this.adaptive) this.log.raised(1, ['beep', 'voice'], 'l2_alarm', new Date());
        } else if (a.level === 1) {
          const key = l1PromptFor(state.reasons, state.fatigue, state.driving);
          const d = this.softDelivery(1, key, state.reasons);
          this.deliverSoft(d, key, false);
          if (this.adaptive) this.log.raised(1, d.channels, key, new Date());
        } else if (a.level >= 2) {
          // L2+ is mandatory and never shaped by preferences (spec §7.4, D-09).
          this.startAlarm();
          if (a.level === 2) this.say('l2_alarm', true);
          if (this.adaptive) {
            const d = conservativeDelivery(
              a.level,
              a.level === 2 ? 'l2_alarm' : a.level === 3 ? 'l3_rest' : 'l4_countdown',
            );
            this.lastDelivery = d;
            this.log.raised(a.level, d.channels, d.promptKey, new Date());
          }
        }
        break;
      case 'remind': {
        // A new risk event while already at L1 (e.g. parked: no siren): beep, and repeat the
        // voice unless it was said in the last 60 s. Ongoing speeding is reminded once a minute
        // by the engine, so that voice is always spoken. A microsleep always gets the wake cue.
        if (state.reasons.includes('microsleep')) {
          this.wakeCue();
          break;
        }
        const key = l1PromptFor(state.reasons, state.fatigue, state.driving);
        this.deliverSoft(this.softDelivery(1, key, state.reasons), key, key === 'l1_speeding');
        break;
      }
      case 'trend_warning': {
        // Non-critical rest suggestion from the fatigue trend: L1-style delivery, never a siren.
        const d = this.softDelivery(1, 'trend_rest', state.reasons);
        this.deliverSoft(d, 'trend_rest', true);
        break;
      }
      case 'face_missing':
        // Two low beeps, then the voice. Queued after any alert that is still being spoken.
        this.beep(660, 150);
        setTimeout(() => this.beep(660, 150), 220);
        this.say('face_missing', true, false);
        break;
      case 'rest':
        this.say('l3_rest', true);
        break;
      case 'countdown':
        this.say('l4_countdown', true);
        break;
      case 'sos':
        this.opts.onSos(state);
        break;
      case 'clear':
        if (a.level < 2) this.stopAlarm();
        if (this.adaptive) this.log.cleared(a.level, new Date());
        break;
      case 'im_ok':
        this.stopAlarm();
        if (this.adaptive) this.log.acknowledged(new Date());
        // After I'M OK the next alert must be heard in full, not muted by the 60 s voice limit.
        this.lastSpoken.clear();
        break;
    }
  }

  /** Three loud beeps and "Wake up!", always spoken (not limited to once a minute). */
  wakeCue() {
    this.beep(1200, 250, 0.6);
    setTimeout(() => this.beep(1200, 250, 0.6), 350);
    setTimeout(() => this.beep(1200, 250, 0.6), 700);
    this.say('l2_alarm', true);
  }

  /** The audio context can be suspended or interrupted (background, phone call, other audio). */
  private resumeAudio(): boolean {
    const c = this.ctx;
    if (!c) return false;
    if (c.state !== 'running') void c.resume().catch(() => undefined);
    return c.state === 'running';
  }

  beep(freq = 880, ms = 180, vol = 0.25) {
    if (!this.ctx || this.muted) return;
    this.resumeAudio();
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.frequency.value = freq;
    gain.gain.value = vol;
    osc.connect(gain).connect(this.ctx.destination);
    const t = this.ctx.currentTime;
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + ms / 1000);
    osc.start(t);
    osc.stop(t + ms / 1000 + 0.02);
  }

  startAlarm() {
    if (this.alarmNodes || this.sirenFallback) return;
    const running = this.resumeAudio();
    if (!running && sirenEl && !this.muted) {
      // Web Audio is not running (suspended / interrupted): play the same siren as an element.
      sirenEl.currentTime = 0;
      void sirenEl.play().catch(() => undefined);
      this.sirenFallback = true;
    }
    if (this.ctx && !this.muted && !this.sirenFallback) {
      // Two-tone siren: a square wave whose pitch is swept by a slow LFO.
      const osc = this.ctx.createOscillator();
      const lfo = this.ctx.createOscillator();
      const lfoGain = this.ctx.createGain();
      const gain = this.ctx.createGain();
      osc.type = 'square';
      osc.frequency.value = 900;
      lfo.frequency.value = 2.5;
      lfoGain.gain.value = 300;
      lfo.connect(lfoGain).connect(osc.frequency);
      gain.gain.value = 0.6;
      osc.connect(gain).connect(this.ctx.destination);
      osc.start();
      lfo.start();
      this.alarmNodes = { osc, gain, lfo };
    }
    if ('vibrate' in navigator) {
      navigator.vibrate([600, 200, 600, 200, 600]);
      this.vibrateTimer = setInterval(() => navigator.vibrate([600, 200, 600, 200, 600]), 2500);
    }
  }

  stopAlarm() {
    if (this.sirenFallback) {
      sirenEl?.pause();
      this.sirenFallback = false;
    }
    if (this.alarmNodes) {
      this.alarmNodes.osc.stop();
      this.alarmNodes.lfo.stop();
      this.alarmNodes = null;
    }
    if (this.vibrateTimer) clearInterval(this.vibrateTimer);
    this.vibrateTimer = null;
    if ('vibrate' in navigator) navigator.vibrate(0);
  }

  /**
   * Plays a pre-recorded clip if bundled, else browser TTS. L1 prompts do not repeat within 60 s.
   * `interrupt = false` waits for the current sentence instead of cutting it off.
   */
  say(key: PromptKey, force = false, interrupt = true) {
    if (this.muted) return;
    const now = performance.now();
    const last = this.lastSpoken.get(key);
    if (!force && last != null && now - last < VOICE_REPEAT_COOLDOWN_MS) return;
    this.lastSpoken.set(key, now);
    const lang = this.opts.language;
    const url = `${import.meta.env.BASE_URL}audio/${lang}/${key}.mp3`;
    if (this.audioOk.get(url) !== false) {
      const audio = new Audio(url);
      // onerror and the rejected play() both fire for a missing clip: speak once, not twice
      // (a second cancel + speak can drop the sentence on Android Chrome).
      let fellBack = false;
      const fallback = () => {
        this.audioOk.set(url, false);
        if (fellBack) return;
        fellBack = true;
        this.speak(key, interrupt);
      };
      audio.onerror = fallback;
      audio.play().then(() => this.audioOk.set(url, true), fallback);
      return;
    }
    this.speak(key, interrupt);
  }

  private speak(key: PromptKey, interrupt = true) {
    if (!('speechSynthesis' in window)) {
      // No clip and no TTS: a short vibration so a soft prompt is not lost (spec §7.9).
      if (this.adaptive && 'vibrate' in navigator) navigator.vibrate([200, 100, 200]);
      return;
    }
    const { text, lang } = promptText(this.opts.language, key);
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = 1;
    u.volume = 1;
    if (interrupt) speechSynthesis.cancel();
    speechSynthesis.speak(u);
  }

  dispose() {
    if (this.adaptive) this.log.end(new Date());
    this.stopAlarm();
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    this.ctx = null; // the shared context stays open for the next trip
  }
}
