"""Coarse location helpers. Events arrive rounded to ~100 m; cells group them for hotspots."""

CELL_DECIMALS = 3  # ~110 m in latitude
MIN_DISTINCT_DRIVERS = 3
HOTSPOT_TYPES = ("harsh_brake", "swerve", "sharp_turn")


def round_coord(x: float | None, decimals: int = CELL_DECIMALS) -> float | None:
    return None if x is None else round(x, decimals)


def cell_key(lat: float | None, lon: float | None) -> str | None:
    if lat is None or lon is None:
        return None
    return f"{lat:.{CELL_DECIMALS}f},{lon:.{CELL_DECIMALS}f}"


def cell_centre(key: str) -> tuple[float, float]:
    lat, lon = key.split(",")
    return float(lat), float(lon)
