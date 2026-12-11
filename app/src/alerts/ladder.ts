/**
 * Alert ladder state machine (docs/SCORING_AND_ALERTS.md §7). Decides the alert level L0–L4
 * from the fused scores, with the agreement rule, safety overrides, hysteresis, I'm OK
 * cooldowns and the SOS countdown.
 *
 * Pure and deterministic: it returns actions; it never plays sound, vibrates or sends an SOS.
 * The Alert Manager turns actions into side effects.
 *
 * Interpretation notes (keep docs in sync):
 * - I'm OK starts a 2-minute cooldown at the level it cleared. A safety override is never
 *   suppressed by that cooldown ("L2 alarms are never suppressed by cooldowns"), and any new
 *   risk event after the press (face: long blink, microsleep, yawn, nod, look-away, face lost;
 *   driving: harsh brake, rapid acceleration, sharp turn, swerve; speeding: a new episode, or
 *   one still going a minute after the last cue) ends the cooldown: it only mutes the risk
 *   the driver already acknowledged.
 * - I'M OK mutes every level up to the one it cleared (pressing it on a siren does not bring
 *   back a beep for the same risk a moment later).
 * - A new risk event while already at L1 (e.g. parked, where L2 is capped) repeats the L1 cue.
 * - Driving or speeding alone stays at L1 ("single-signal risk is capped at L1"): the sustained
 *   R ≥ 75 and the three-L1 routes to L3 need fatigue (F) or agreement, so a speeding driver
 *   gets repeated voice warnings, never a siren or an SOS.
 * - The forced rest suggestion after three I'm OK presses is a prompt only; it does not arm SOS.
 */
import * as T from '../config/thresholds';
import type { AlertLevel } from '../types';

export type OverrideKind = 'microsleep' | 'look_away';

export interface LadderInput {
  t: number;
  R: number;
  F: number;
  agree: boolean;
  /** A safety override condition is active right now (already speed-gated by the engine). */
  override: OverrideKind | null;
  /** A new microsleep started this tick (for the "second microsleep within 10 min" rule). */
  newMicrosleep: boolean;
  /** New risk evidence this tick (any new face, driving or speeding event): ends I'M OK cooldowns. */
  newEvidence?: boolean;
  /** Same evidence, used to repeat the L1 cue (beep; voice at most once a minute) while at L1. */
  remind?: boolean;
  perclos: number;
  drivingMs: number;
  speedKmh: number | null;
  /** Replay mode disables the parked cap. */
  replay: boolean;
}

export type LadderAction =
  | { kind: 'raise'; level: AlertLevel; from: AlertLevel; reason: string }
  | { kind: 'clear'; level: AlertLevel; from: AlertLevel }
  | { kind: 'countdown'; endsAt: number }
  | { kind: 'sos' }
  | { kind: 'rest' }
  | { kind: 'remind'; level: AlertLevel }
  /** No face in the camera for a few seconds (raised by the engine, not a level change). */
  | { kind: 'face_missing'; ms: number }
  /**
   * Fatigue indicators have been rising (trend engine, raised by the engine). A non-critical,
   * L1-style rest prompt only: it is not a level and never arms an alarm or SOS.
   */
  | { kind: 'trend_warning'; status: 'worsening' | 'persistent' }
  | { kind: 'im_ok'; from: AlertLevel };

export class AlertLadder {
  level: AlertLevel = 0;
  countdownEndsAt: number | null = null;
  sosSent = false;
  private alarmSince: number | null = null;
  private belowSince: number | null = null;
  private r75Since: number | null = null;
  private stoppedSince: number | null = null;
  private l1Entries: number[] = [];
  private l2Entries: number[] = [];
  private alarmEntries: number[] = [];
  private microsleeps: number[] = [];
  private okTimes: number[] = [];
  private cooldownUntil: Record<number, number> = {};
  private levelBeforeSos: AlertLevel = 0;
  private lastL1CueT = -Infinity;

  /**
   * `sos: false`: the ladder never starts the SOS countdown itself (no L4). Used by the engine
   * since the five warning modes (warningModes.ts) own the SOS path; the default keeps L4.
   */
  constructor(private readonly opts: { sos?: boolean } = {}) {}

  private cooled(level: number, t: number) {
    return (this.cooldownUntil[level] ?? -Infinity) > t;
  }

  private parked(i: LadderInput): boolean {
    if (i.replay) return false;
    if (i.speedKmh != null && i.speedKmh < T.PARKED_SPEED_KMH) {
      if (this.stoppedSince == null) this.stoppedSince = i.t;
    } else {
      this.stoppedSince = null;
    }
    return this.stoppedSince != null && i.t - this.stoppedSince > T.PARKED_HOLD_MS;
  }

  private startCountdown(t: number, out: LadderAction[]) {
    if (this.opts.sos === false) return;
    if (this.countdownEndsAt != null || this.sosSent) return;
    this.levelBeforeSos = this.level === 4 ? this.levelBeforeSos : this.level;
    const from = this.level;
    this.level = 4;
    this.countdownEndsAt = t + T.L4_COUNTDOWN_MS;
    out.push({ kind: 'raise', level: 4, from, reason: 'no_response' });
    out.push({ kind: 'countdown', endsAt: this.countdownEndsAt });
  }

  tick(i: LadderInput): LadderAction[] {
    const out: LadderAction[] = [];
    const { t, R } = i;
    const parked = this.parked(i);
    if (i.newEvidence) this.cooldownUntil = {};

    // ---- L4: countdown → SOS ----
    if (i.newMicrosleep) {
      this.microsleeps = this.microsleeps.filter((m) => t - m <= T.L4_SECOND_MICROSLEEP_WINDOW_MS);
      this.microsleeps.push(t);
      if (this.microsleeps.length >= 2 && !parked && this.opts.sos !== false) {
        this.startCountdown(t, out);
        return out;
      }
    }
    if (this.level === 4) {
      if (this.countdownEndsAt != null && t >= this.countdownEndsAt) {
        this.countdownEndsAt = null;
        this.sosSent = true;
        out.push({ kind: 'sos' });
      }
      return out;
    }

    // ---- Candidate levels ----
    if (R >= T.L3_RISK_SUSTAINED) this.r75Since ??= t;
    else this.r75Since = null;
    const c1 = R >= T.L1_RISK;
    const c2Agree = R >= T.L2_RISK && i.agree;
    const c2 = (c2Agree && !this.cooled(2, t)) || i.override != null;
    const driverState = i.agree || i.F >= T.L3_RISK_SUSTAINED;
    const c3 =
      (this.r75Since != null && t - this.r75Since >= T.L3_RISK_SUSTAINED_MS && driverState) ||
      i.perclos >= T.PERCLOS_SEVERE ||
      (i.drivingMs > T.L3_LONG_DRIVE_MS && i.F >= T.L3_LONG_DRIVE_F);

    let target: AlertLevel = 0;
    if (c1 && !this.cooled(1, t)) target = 1;
    if (c2 && !parked) target = 2;
    if (c3 && !parked && !this.cooled(3, t)) target = 3;
    // Single-signal risk is capped at L1: c2 needs agreement or an override, so nothing else to do.

    if (target > this.level) {
      const from = this.level;
      if (target === 1 && from === 0) {
        this.l1Entries = this.l1Entries.filter((x) => t - x <= T.L3_THREE_L1_WINDOW_MS);
        this.l1Entries.push(t);
        const fatigueL1 = i.agree || i.F >= T.L1_RISK;
        if (this.l1Entries.length >= 3 && fatigueL1 && !parked && !this.cooled(3, t)) target = 3;
      }
      if (target === 2 && from < 2) {
        this.l2Entries = this.l2Entries.filter((x) => t - x <= T.L3_TWO_L2_WINDOW_MS);
        this.l2Entries.push(t);
        if (this.l2Entries.length >= 2 && !this.cooled(3, t)) target = 3;
      }
      this.level = target;
      this.belowSince = null;
      const reason = i.override ?? (c2Agree ? 'agree' : target === 3 ? 'rest' : 'risk');
      out.push({ kind: 'raise', level: target, from, reason });
      if (target === 3) out.push({ kind: 'rest' });
      if (target >= 2 && from < 2) {
        this.alarmEntries = this.alarmEntries.filter((x) => t - x <= T.L4_ALARMS_WINDOW_MS);
        this.alarmEntries.push(t);
        if (this.alarmEntries.length >= T.L4_ALARMS_COUNT && !parked && this.opts.sos !== false) {
          this.startCountdown(t, out);
          return out;
        }
      }
    } else if (target < this.level) {
      // Hysteresis: clear only after R stays 10 below the level's trigger for 10 s.
      const trigger = this.level >= 2 ? (this.level === 2 ? T.L2_RISK : T.L1_RISK) : T.L1_RISK;
      if (R < trigger - T.HYSTERESIS_DROP && i.override == null) {
        this.belowSince ??= t;
        if (t - this.belowSince >= T.HYSTERESIS_HOLD_MS) {
          const from = this.level;
          this.level = target;
          this.belowSince = null;
          out.push({ kind: 'clear', level: target, from });
        }
      } else {
        this.belowSince = null;
      }
    } else {
      this.belowSince = null;
    }
    if (out.some((a) => a.kind === 'raise' && a.level === 1)) this.lastL1CueT = t;
    if (
      i.remind &&
      this.level === 1 &&
      !out.some((a) => a.kind === 'raise') &&
      t - this.lastL1CueT >= T.L1_REMIND_MIN_GAP_MS
    ) {
      this.lastL1CueT = t;
      out.push({ kind: 'remind', level: 1 });
    }

    // ---- L2/L3 with no I'm OK for 15 s → SOS countdown ----
    if (this.level >= 2) {
      this.alarmSince ??= t;
      if (t - this.alarmSince >= T.L4_NO_OK_MS) this.startCountdown(t, out);
    } else {
      this.alarmSince = null;
    }
    return out;
  }

  /** Driver pressed I'M OK (or said "OK"). */
  imOk(t: number): LadderAction[] {
    const out: LadderAction[] = [];
    const from = this.level;
    const cooledLevel = from === 4 ? this.levelBeforeSos : from;
    for (let l = 1; l <= cooledLevel; l++) this.cooldownUntil[l] = t + T.IM_OK_COOLDOWN_MS;
    out.push({ kind: 'im_ok', from });
    if (from > 0) out.push({ kind: 'clear', level: 0, from });
    this.level = 0;
    this.countdownEndsAt = null;
    this.sosSent = false;
    this.alarmSince = null;
    this.belowSince = null;
    this.r75Since = null;
    this.okTimes = this.okTimes.filter((x) => t - x <= T.IM_OK_FORCE_REST_WINDOW_MS);
    this.okTimes.push(t);
    if (this.okTimes.length >= T.IM_OK_FORCE_REST_COUNT) {
      this.okTimes = [];
      out.push({ kind: 'rest' });
    }
    return out;
  }
}
