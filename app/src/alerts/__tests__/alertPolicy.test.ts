/** Adaptive alert delivery (spec §7.11): delivery only, L2+ mandatory, safe fallbacks. */
import { describe, expect, it } from 'vitest';
import type { AlertLevel } from '../../types';
import { AlertDeliveryLog } from '../alertHistory';
import { conservativeDelivery, safeDelivery, selectDelivery, type AlertPolicyInput } from '../alertPolicy';

const input = (o: Partial<AlertPolicyInput> = {}): AlertPolicyInput => ({
  riskLevel: 1,
  riskReasons: ['long_blink'],
  language: 'en',
  capabilities: { audio: true, vibration: true, screen: true },
  preferences: { l1VoiceEnabled: true, l1HapticEnabled: false },
  activeAlertId: null,
  policyVersion: 'alert-policy-1',
  promptKey: 'l1_drowsy',
  ...o,
});

describe('alert policy', () => {
  it('default L1 is exactly the existing beep + voice', () => {
    expect(selectDelivery(input()).channels.sort()).toEqual(['beep', 'visual', 'voice']);
    expect(selectDelivery(input()).channels.sort()).toEqual(
      conservativeDelivery(1, 'l1_drowsy').channels.sort(),
    );
  });

  it('L2, L3 and L4 stay loud and mandatory whatever the preferences', () => {
    const quiet = { preferences: { l1VoiceEnabled: false, l1HapticEnabled: false } };
    for (const level of [2, 3, 4] as AlertLevel[]) {
      const d = selectDelivery(input({ ...quiet, riskLevel: level }));
      expect(d.mandatory).toBe(true);
      expect(d.channels).toEqual(conservativeDelivery(level, 'l1_drowsy').channels);
      expect(d.channels).toContain('beep');
      expect(d.channels).toContain('vibration');
    }
    expect(selectDelivery(input({ riskLevel: 3 })).channels).toContain('rest_prompt');
    expect(selectDelivery(input({ riskLevel: 4 })).channels).toContain('sos');
  });

  it('L1 voice off: beep instead; haptic on adds vibration', () => {
    const d = selectDelivery(input({ preferences: { l1VoiceEnabled: false, l1HapticEnabled: true } }));
    expect(d.channels).not.toContain('voice');
    expect(d.channels).toEqual(expect.arrayContaining(['beep', 'vibration', 'visual']));
  });

  it('no audio: falls back to vibration; nothing at all: still visual', () => {
    const d = selectDelivery(input({ capabilities: { audio: false, vibration: true, screen: true } }));
    expect(d.channels).toEqual(expect.arrayContaining(['vibration', 'visual']));
    expect(d.channels).not.toContain('voice');
    const n = selectDelivery(input({ capabilities: { audio: false, vibration: false, screen: false } }));
    expect(n.channels).toEqual(['visual']);
  });

  it('a policy failure uses the conservative default for the same level', () => {
    const broken = input({ riskLevel: 1 });
    Object.defineProperty(broken, 'preferences', {
      get() {
        throw new Error('corrupt preferences');
      },
    });
    const d = safeDelivery(broken);
    expect(d.failed).toBe(true);
    expect(d.channels).toEqual(conservativeDelivery(1, 'l1_drowsy').channels);
  });

  it('the output has no level: it cannot change the risk decision', () => {
    expect(Object.keys(selectDelivery(input()))).not.toContain('riskLevel');
  });
});

describe('alert delivery log', () => {
  const ids = () => {
    let n = 0;
    return () => `id${++n}`;
  };
  const now = new Date('2026-12-10T10:00:00Z');

  it('escalation stays in one instance; I’M OK acknowledges the active alert only', () => {
    const log = new AlertDeliveryLog(ids(), 'v1');
    log.raised(1, ['beep'], 'l1_drowsy', now);
    log.raised(1, ['beep'], 'l1_drowsy', now); // same continuing condition: no duplicate
    log.raised(2, ['beep', 'voice'], 'l2_alarm', now);
    expect(log.records).toHaveLength(2);
    expect(log.records[0].outcome).toBe('escalated');
    expect(log.records[1].instanceId).toBe(log.records[0].instanceId);
    log.acknowledged(now);
    expect(log.records[1].outcome).toBe('acknowledged');
    expect(log.records[1].acknowledgedAt).not.toBeNull();
    expect(log.records[0].acknowledgedAt).toBeNull();
    log.raised(1, ['beep'], 'l1_drowsy', now);
    expect(log.records[2].instanceId).not.toBe(log.records[0].instanceId);
    log.cleared(0, now);
    expect(log.records[2].outcome).toBe('expired');
  });
});
