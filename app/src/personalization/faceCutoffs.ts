/**
 * Per-driver eye and yawn cut-offs (Patil's choice, 11 Dec 2026).
 *
 * Every trip starts with a 10 s calibration that measures this driver's open-eye EAR and resting
 * mouth ratio; the closed-eye cut-off is a fixed share of the open eye (calibrator.ts), and a yawn
 * is the resting mouth plus YAWN_MAR_DELTA. That already fits narrow and wide eyes, but rests on
 * one 10 s measurement. Here each driver's calibrations are remembered, and from the 5th trip on
 * a new calibration is kept within a band around the driver's usual values: a calibration taken
 * while tired, squinting into glare or glancing down cannot set a wrong cut-off for the trip.
 *
 * Only the eye and mouth measurement cut-offs are personal. The time limits (long blink,
 * microsleep, look-away) and the safety overrides are the same for every driver.
 */
import { closedEyeThreshold } from '../calibration/calibrator';
import { intelligenceConfig } from '../config/intelligence';
import { learning } from '../config/learning';
import { clamp, median } from '../lib/math';
import type { CalibrationProfile, PersonalBaselineProfile } from '../types';

const P = intelligenceConfig.personalization;

export type CalibrationHistory = NonNullable<PersonalBaselineProfile['calibrationHistory']>;

export interface FaceCutoffs {
  /** What the detectors use: today's calibration, kept near the driver's usual values. */
  profile: CalibrationProfile;
  /** 'today': this trip's calibration alone (fewer than learning().cutoffTrips stored). */
  source: 'today' | 'usual';
  /** Today's measurement was outside the band and was pulled back to it. */
  adjusted: boolean;
  usualEarOpen: number | null;
  usualMarClosed: number | null;
  /** Calibrations stored for this driver before this trip. */
  trips: number;
}

export function faceCutoffs(
  cal: CalibrationProfile,
  history: CalibrationHistory | null | undefined,
): FaceCutoffs {
  const trips = history ? Math.min(history.earOpen.length, history.marClosed.length) : 0;
  if (!history || trips < learning().cutoffTrips)
    return {
      profile: cal,
      source: 'today',
      adjusted: false,
      usualEarOpen: null,
      usualMarClosed: null,
      trips,
    };
  const usualEar = median(history.earOpen);
  const usualMar = median(history.marClosed);
  const earOpen = clamp(cal.earOpen, usualEar * (1 - P.cutoffEarBand), usualEar * (1 + P.cutoffEarBand));
  const marClosed = clamp(cal.marClosed, usualMar - P.cutoffMarBand, usualMar + P.cutoffMarBand);
  const adjusted = earOpen !== cal.earOpen || marClosed !== cal.marClosed;
  return {
    profile: adjusted ? { ...cal, earOpen, earClosedThreshold: closedEyeThreshold(earOpen), marClosed } : cal,
    source: 'usual',
    adjusted,
    usualEarOpen: usualEar,
    usualMarClosed: usualMar,
    trips,
  };
}

/** Adds this trip's (unadjusted) calibration to the driver's history; oldest drop out first. */
export function rememberCalibration(
  history: CalibrationHistory | null | undefined,
  cal: CalibrationProfile,
): CalibrationHistory {
  const keep = (xs: number[] | undefined, v: number) => [...(xs ?? []), v].slice(-P.cutoffMaxTrips);
  return {
    version: 1,
    earOpen: keep(history?.earOpen, cal.earOpen),
    marClosed: keep(history?.marClosed, cal.marClosed),
  };
}
