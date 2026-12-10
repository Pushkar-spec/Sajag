/**
 * Alert delivery records (spec §7.6–7.7): one alert instance runs from leaving L0 until the
 * level is back at L0; an escalation is a state transition inside that instance (the previous
 * level's record ends as "escalated"), and I'M OK acknowledges the active record.
 *
 * Records are kept on the phone for evaluation only. An acknowledgement is NOT proof the
 * driver is safe, and nothing here changes future alerts (no automatic learning, §7.6).
 */
import type { AlertChannel, AlertDeliveryRecord, AlertLevel } from '../types';

export class AlertDeliveryLog {
  readonly records: AlertDeliveryRecord[] = [];
  private active: AlertDeliveryRecord | null = null;
  private instanceId: string | null = null;

  constructor(
    private readonly newId: () => string,
    private readonly policyVersion: string,
  ) {}

  get activeAlertId(): string | null {
    return this.active?.id ?? null;
  }

  /** The ladder raised a level (1–4). */
  raised(level: AlertLevel, channels: AlertChannel[], promptKey: string, at: Date) {
    if (this.active && this.active.alertLevel === level) return; // same continuing condition
    if (this.active) this.close('escalated', at);
    this.instanceId ??= this.newId();
    this.active = {
      id: this.newId(),
      instanceId: this.instanceId,
      alertLevel: level,
      selectedChannels: channels,
      promptKey,
      startedAt: at.toISOString(),
      acknowledgedAt: null,
      dismissedAt: null,
      outcome: 'unknown',
      policyVersion: this.policyVersion,
    };
    this.records.push(this.active);
  }

  /** I'M OK: acknowledges the active alert only. */
  acknowledged(at: Date) {
    if (!this.active) return;
    this.active.acknowledgedAt = at.toISOString();
    this.close('acknowledged', at);
    this.instanceId = null;
  }

  /** The ladder cleared to `level`. Back at L0 ends the instance. */
  cleared(level: AlertLevel, at: Date) {
    if (!this.active) return;
    if (level === 0) {
      this.close('expired', at);
      this.instanceId = null;
    } else if (level < this.active.alertLevel) {
      this.close('expired', at);
    }
  }

  /** Trip ended with an alert still open. */
  end(at: Date) {
    if (this.active) this.close('cancelled', at);
    this.instanceId = null;
  }

  private close(outcome: AlertDeliveryRecord['outcome'], at: Date) {
    if (!this.active) return;
    this.active.outcome = outcome;
    this.active.dismissedAt ??= at.toISOString();
    this.active = null;
  }
}
