"""Driver profile for the dashboard, computed from synced trips and events (rule based).

Mirrors the phone's per-driver learning (app/src/profile/driverProfile.ts) so the two agree:
habits per 100 km and per hour, fatigue signs by hour of day (India time), risky hours, the
safety trend over the last trips and plain-language coaching lines.
"""

from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))

HABIT_GROUPS: dict[str, tuple[str, ...]] = {
    "harsh": ("harsh_brake", "rapid_accel", "sharp_turn", "swerve"),
    "rash": ("rash_driving",),
    "speeding": ("speeding",),
    "distraction": ("look_away", "face_lost", "phone_use"),
    "fatigue": ("long_blink", "microsleep", "yawn", "head_nod", "lane_weave"),
}
FATIGUE_SIGNS = set(HABIT_GROUPS["fatigue"])
NOT_RISKS = {"alert_raised", "alert_cleared", "im_ok", "rest_suggested", "sos", "break_reminder"}

# Same rule as the phone (thresholds.ts PROFILE_RISKY_*): an hour is risky when it has at least
# 20 min of driving, 2+ fatigue signs, and a sign rate at least twice the rest of the day's
# (which needs 20 min of driving too, or there is nothing to compare with).
RISKY_MIN_DRIVING_MIN = 20
RISKY_MIN_SIGNS = 2
RISKY_RATE_FACTOR = 2.0
TREND_TRIPS = 5
TREND_MIN_CHANGE = 3.0
MIN_KM_FOR_RATE = 1.0
MIN_HOURS_FOR_RATE = 0.25


def ist_hour(ts: datetime) -> int:
    """Hour of day in India; naive timestamps (SQLite) are UTC."""
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=UTC)
    return ts.astimezone(IST).hour


def spread_minutes(start: datetime, minutes: float) -> list[float]:
    """Splits a trip's driving minutes over the India-time hours it covered."""
    out = [0.0] * 24
    if start.tzinfo is None:
        start = start.replace(tzinfo=UTC)
    t = start.astimezone(IST)
    left = max(0.0, min(minutes, 24 * 60 * 7))
    while left > 1e-9:
        to_next = 60 - t.minute - t.second / 60
        step = min(left, to_next)
        out[t.hour] += step
        t += timedelta(minutes=step)
        left -= step
    return out


def risky_hours(driving_min: list[float], signs: list[int]) -> list[int]:
    total_min, total_signs = sum(driving_min), sum(signs)
    if total_min <= 0 or total_signs <= 0:
        return []
    out = []
    for h in range(24):
        if driving_min[h] < RISKY_MIN_DRIVING_MIN or signs[h] < RISKY_MIN_SIGNS:
            continue
        rate = signs[h] / (driving_min[h] / 60)
        rest_min = total_min - driving_min[h]
        if rest_min < RISKY_MIN_DRIVING_MIN:  # nothing to compare with
            continue
        rest_rate = (total_signs - signs[h]) / (rest_min / 60)
        if rate >= RISKY_RATE_FACTOR * rest_rate:
            out.append(h)
    return out


@dataclass
class TripRow:
    started_at: datetime
    duration_min: float | None
    distance_km: float | None
    safety_score: float | None


def _avg(xs: list[float]) -> float | None:
    return round(sum(xs) / len(xs), 1) if xs else None


def safety_trend(trips_newest_first: list[TripRow]) -> tuple[float | None, float | None, str]:
    scores = [t.safety_score for t in trips_newest_first if t.safety_score is not None]
    recent, previous = _avg(scores[:TREND_TRIPS]), _avg(scores[TREND_TRIPS : 2 * TREND_TRIPS])
    if recent is None or previous is None or len(scores) < TREND_TRIPS + 1:
        return recent, previous, "not_enough_data"
    if recent - previous >= TREND_MIN_CHANGE:
        return recent, previous, "improving"
    if previous - recent >= TREND_MIN_CHANGE:
        return recent, previous, "worsening"
    return recent, previous, "steady"


def coaching(counts: Counter, per_hour: dict[str, float | None], risky: list[int], trend: str) -> list[str]:
    """Up to three plain-language tips, most important first (hard-coded rules)."""
    tips: list[str] = []
    if counts.get("microsleep", 0) > 0:
        tips.append(
            "Had microsleeps (eyes closed 2 s or more). Talk to the driver about sleep before shifts; "
            "no driving after under 5 hours of sleep."
        )
    if risky:
        hours = ", ".join(f"{h:02d}:00" for h in risky[:3])
        tips.append(f"Tires most around {hours}. Schedule breaks or lighter duties at that time.")
    ranked = sorted(
        (k for k in ("rash", "harsh", "speeding", "distraction", "fatigue") if (per_hour.get(k) or 0) > 0),
        key=lambda k: -(per_hour[k] or 0) * {"rash": 3, "distraction": 2}.get(k, 1),
    )
    text = {
        "rash": "Drives rashly (several harsh moves close together). Coach calm, early braking.",
        "harsh": "Brakes and accelerates harshly. Keep a 3-second gap and anticipate stops.",
        "speeding": "Speeds often. Plan routes with enough time; the phone warns above the limit.",
        "distraction": "Looks away or uses the phone while moving. Keep the phone mounted and silent.",
        "fatigue": "Shows signs of tiredness. Encourage a 15-minute break every 2 hours.",
    }
    for k in ranked:
        if len(tips) >= 3:
            break
        if k == "fatigue" and (risky or counts.get("microsleep", 0) > 0):
            continue
        tips.append(text[k])
    if trend == "worsening" and len(tips) < 3:
        tips.append("Safety score is falling over the last trips. A short check-in would help.")
    if not tips:
        tips.append("Driving steadily with few risky events. Keep it up.")
    return tips[:3]


def build_profile(trips: Iterable[TripRow], events: Iterable[tuple[str, datetime]]) -> dict:
    """Everything DriverProfileOut needs except identity and the phone's learned profile."""
    trips = sorted(trips, key=lambda t: t.started_at, reverse=True)
    km = sum(t.distance_km or 0 for t in trips)
    minutes = sum(t.duration_min or 0 for t in trips)
    hours = minutes / 60
    driving_by_hour = [0.0] * 24
    for t in trips:
        for h, m in enumerate(spread_minutes(t.started_at, t.duration_min or 0)):
            driving_by_hour[h] += m
    counts: Counter = Counter()
    signs_by_hour = [0] * 24
    for etype, ts in events:
        if etype in NOT_RISKS:
            continue
        counts[etype] += 1
        if etype in FATIGUE_SIGNS:
            signs_by_hour[ist_hour(ts)] += 1

    habits, per_hour = [], {}
    for key, types in HABIT_GROUPS.items():
        n = sum(counts.get(t, 0) for t in types)
        ph = round(n / hours, 2) if hours >= MIN_HOURS_FOR_RATE else None
        per_hour[key] = ph
        habits.append(
            {
                "key": key,
                "count": n,
                "per_100km": round(n / km * 100, 1) if km >= MIN_KM_FOR_RATE else None,
                "per_hour": ph,
            }
        )
    risky = risky_hours(driving_by_hour, signs_by_hour)
    recent, previous, trend = safety_trend(trips)
    return {
        "trips": len(trips),
        "distance_km": round(km, 1),
        "driving_hours": round(hours, 1),
        "habits": habits,
        "top_risks": [k for k, _ in counts.most_common(3)],
        "fatigue_by_hour": signs_by_hour,
        "driving_min_by_hour": [round(m, 1) for m in driving_by_hour],
        "risky_hours": risky,
        "safety_recent": recent,
        "safety_previous": previous,
        "trend": trend,
        "coaching": coaching(counts, per_hour, risky, trend),
    }
