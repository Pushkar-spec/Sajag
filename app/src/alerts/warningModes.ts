/**
 * Five warning modes (Patil, 11 Dec 2026). Decides what the driver sees and hears; the alert
 * ladder (ladder.ts) still scores and records levels, and feeds the fatigue mode.
 *
 *   low     small warning on screen, no sound: small safety cues (yawn, speeding, sharp turn,
 *           swerve, a short look away, face lost, a first L1 risk rise). A sudden change from
 *           the driver's own blink normal (liveNorms.ts) is low too, with one soft beep.
 *   mid     warning on screen + 2 beeps: eyes closed 1–3 s (microsleep), head nod, rapid
 *           acceleration, harsh braking, looking away ≥ 4 s at speed.
 *   high    warning on screen + continuous siren: eyes closed ≥ 3 s ("long sleep").
 *   sos     high warning on for WARN_SOS_AFTER_HIGH_MS with no response → countdown → SOS.
 *   fatigue driving-fatigue warning: screen + a beep, never a siren or an SOS (fatigue and
 *           driving risk agree, sustained risk, severe PERCLOS, long drive, fatigue trend).
 *
 * High and SOS stop, and the app goes back to normal, as soon as the driver's eyes are seen open
 * again (WARN_CLEAR_OPEN_MS) or I'M OK is pressed. A face that is not visible is not "open":
 * a driver slumped out of view keeps the alarm and the SOS path. Parked (known speed below
 * PARKED_SPEED_KMH) the siren still sounds but no SOS is sent.
 *
 * Pure and deterministic: it returns actions; the Alert Manager makes the sound.
 */
import * as T from '../config/thresholds';
import type { EventType } from '../types';
import type { LadderAction } from './ladder';

export type WarningMode = 'none' | 'low' | 'mid' | 'fatigue' | 'high' | 'sos';

export type WarningAction =
  | { kind: 'warn'; mode: WarningMode; reason: string }
  | { kind: 'beeps'; count: 1 | 2 }
  | { kind: 'siren_start' }
  | { kind: 'siren_stop' }
  | { kind: 'warn_countdown'; endsAt: number }
  | { kind: 'warn_sos' };

export interface WarningInput {
  t: number;
  /** Current eye closure in ms (0 = eyes not closed). */
  closureMs: number;
  /** Eyes seen open continuously for this long (0 while closed or when no face is visible). */
  openMs: number;
  /** Detector events that started this tick. */
  newEvents: EventType[];
  /** Looking away for OVERRIDE_LOOK_AWAY_MS at speed right now. */
  lookAwayAtSpeed: boolean;
  /** Ladder actions of this tick (fatigue mode follows the ladder's fatigue routes). */
  ladder: LadderAction[];
  /** Ladder level after this tick (fatigue mode lasts while it stays ≥ 2 from fatigue). */
  ladderLevel: number;
  parked: boolean;
  /** A sudden change from the driver's own normal started this tick (liveNorms.ts), or null. */
  personalChange?: string | null;
}

export interface WarningView {
  mode: WarningMode;
  /** What caused it (event type or 'fatigue' / 'eyes_closed'), for the screen. */
  reason: string | null;
  since: number | null;
  countdownEndsAt: number | null;
  sosSent: boolean;
}

const MID_EVENTS = new Set<EventType>(['head_nod', 'rapid_accel', 'harsh_brake']);
/** Eye closures are judged by their running length, not by these end-of-closure events. */
const CLOSURE_EVENTS = new Set<EventType>(['long_blink', 'microsleep']);
const RANK: Record<WarningMode, number> = { none: 0, low: 1, mid: 2, fatigue: 3, high: 4, sos: 5 };

export class WarningModes {
  mode: WarningMode = 'none';
  reason: string | null = null;
  since: number | null = null;
  countdownEndsAt: number | null = null;
  sosSent = false;
  private showUntil = -Infinity;
  private highSince: number | null = null;
  /** Start time of the closure already warned (mid) or acknowledged (I'M OK), so it is not repeated. */
  private midClosureStart: number | null = null;
  private ackClosureStart: number | null = null;
  private lastMidT = -Infinity;
  /** Fatigue warning: while the ladder stays ≥ 2 from fatigue, or until this time (trend / rest). */
  private fatigueLadder = false;
  private fatigueUntil = -Infinity;
  private lastFatigueBeepT = -Infinity;
  private lookAwayWas = false;

  view(): WarningView {
    return {
      mode: this.mode,
      reason: this.reason,
      since: this.since,
      countdownEndsAt: this.countdownEndsAt,
      sosSent: this.sosSent,
    };
  }

  private set(mode: WarningMode, reason: string, t: number, out: WarningAction[]) {
    if (this.mode !== mode || this.reason !== reason) out.push({ kind: 'warn', mode, reason });
    if (this.mode !== mode) this.since = t;
    this.mode = mode;
    this.reason = reason;
  }

  private backToNormal(out: WarningAction[]) {
    if (this.mode === 'high' || this.mode === 'sos') out.push({ kind: 'siren_stop' });
    if (this.mode !== 'none') out.push({ kind: 'warn', mode: 'none', reason: '' });
    this.mode = 'none';
    this.reason = null;
    this.since = null;
    this.highSince = null;
    this.countdownEndsAt = null;
    this.sosSent = false;
    this.showUntil = -Infinity;
  }

  step(i: WarningInput): WarningAction[] {
    const out: WarningAction[] = [];
    const { t } = i;
    const closureStart = i.closureMs > 0 ? t - i.closureMs : null;
    if (closureStart == null) this.ackClosureStart = null;
    const acked =
      closureStart != null && this.ackClosureStart != null && closureStart <= this.ackClosureStart + 1;

    // Fatigue routes of the ladder (agreement, sustained risk, PERCLOS, long drive) and the trend.
    for (const a of i.ladder) {
      if (a.kind === 'raise' && a.level >= 2 && a.reason !== 'microsleep' && a.reason !== 'look_away')
        this.fatigueLadder = true;
      if (a.kind === 'rest' || a.kind === 'trend_warning') this.fatigueUntil = t + T.WARN_FATIGUE_SHOW_MS;
    }
    if (i.ladderLevel < 2) this.fatigueLadder = false;
    const fatigue = this.fatigueLadder || t <= this.fatigueUntil;

    // ---- High / SOS: until the eyes are seen open or I'M OK ----
    if (this.mode === 'high' || this.mode === 'sos') {
      if (i.openMs >= T.WARN_CLEAR_OPEN_MS) {
        this.backToNormal(out);
        return out;
      }
      if (this.mode === 'high' && !i.parked && t - (this.highSince ?? t) >= T.WARN_SOS_AFTER_HIGH_MS) {
        this.countdownEndsAt = t + T.L4_COUNTDOWN_MS;
        this.set('sos', 'no_response', t, out);
        out.push({ kind: 'warn_countdown', endsAt: this.countdownEndsAt });
      }
      if (this.mode === 'sos' && !this.sosSent && this.countdownEndsAt != null && t >= this.countdownEndsAt) {
        this.sosSent = true;
        out.push({ kind: 'warn_sos' });
      }
      return out;
    }

    // ---- High: eyes closed ≥ 3 s ----
    if (i.closureMs >= T.WARN_HIGH_CLOSED_MS && !acked) {
      this.highSince = t;
      this.set('high', 'eyes_closed', t, out);
      out.push({ kind: 'siren_start' });
      return out;
    }

    // ---- Mid: eyes closed 1–3 s, head nod, rapid acceleration, harsh braking, long look away ----
    let mid: string | null = null;
    if (i.closureMs >= T.WARN_MID_CLOSED_MS && !acked && this.midClosureStart !== closureStart) {
      this.midClosureStart = closureStart;
      mid = 'eyes_closed';
    }
    mid ??= i.newEvents.find((e) => MID_EVENTS.has(e)) ?? null;
    if (!mid && i.lookAwayAtSpeed && !this.lookAwayWas) mid = 'look_away';
    this.lookAwayWas = i.lookAwayAtSpeed;
    if (mid) {
      if (t - this.lastMidT >= T.WARN_MID_MIN_GAP_MS) out.push({ kind: 'beeps', count: 2 });
      this.lastMidT = t;
      this.set('mid', mid, t, out);
      this.showUntil = t + T.WARN_SHOW_MS;
      return out;
    }
    const shown = t <= this.showUntil;

    // ---- Driving fatigue: screen + a beep (repeated at most once a minute), no siren, no SOS ----
    if (fatigue) {
      if (t - this.lastFatigueBeepT >= T.WARN_FATIGUE_REPEAT_MS) {
        out.push({ kind: 'beeps', count: 1 });
        this.lastFatigueBeepT = t;
      }
      if (this.mode !== 'mid' || !shown) this.set('fatigue', 'fatigue', t, out);
      return out;
    }

    // ---- Low: on screen only ----
    const low =
      (i.personalChange ? 'personal_change' : null) ??
      i.newEvents.find((e) => !MID_EVENTS.has(e) && !CLOSURE_EVENTS.has(e)) ??
      (i.ladder.some((a) => a.kind === 'raise' && a.level === 1) ? 'risk' : null);
    if (low && (RANK[this.mode] <= RANK.low || !shown)) {
      // A sudden change from the driver's own normal gets one soft beep; other low cues are silent.
      if (low === 'personal_change') out.push({ kind: 'beeps', count: 1 });
      this.set('low', low, t, out);
      this.showUntil = t + T.WARN_SHOW_MS;
      return out;
    }

    // ---- Expiry ----
    if (this.mode !== 'none' && !shown) this.backToNormal(out);
    return out;
  }

  /** I'M OK: stops the sound and any SOS countdown, and returns to normal at once. */
  imOk(t: number, closureMs: number): WarningAction[] {
    const out: WarningAction[] = [];
    if (closureMs > 0) this.ackClosureStart = t - closureMs;
    this.fatigueLadder = false;
    this.fatigueUntil = -Infinity;
    this.backToNormal(out);
    return out;
  }
}
