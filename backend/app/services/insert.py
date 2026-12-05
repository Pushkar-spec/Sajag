"""Dialect-aware INSERT ... ON CONFLICT DO NOTHING, so offline re-sends never duplicate rows."""

from typing import Any

from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.orm import Session


def insert_ignore(s: Session, table: Any, rows: list[dict]) -> int:
    """Inserts rows, skipping primary-key conflicts. Returns how many rows were inserted."""
    if not rows:
        return 0
    dialect = s.get_bind().dialect.name
    ins = postgresql.insert if dialect == "postgresql" else sqlite.insert
    inserted = 0
    for row in rows:  # per-row so we can count conflicts portably
        res = s.execute(ins(table).values(**row).on_conflict_do_nothing())
        inserted += res.rowcount or 0
    return inserted
