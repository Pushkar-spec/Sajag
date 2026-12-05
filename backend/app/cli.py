"""Admin CLI: create fleet / family viewers (prints the token and invite code once).

python -m app.cli create-viewer --kind fleet --name "Demo Fleet"
"""

import argparse
from uuid import uuid4

from .auth import hash_secret, new_secret
from .config import get_settings
from .db import Database, Viewer


def create_viewer(db: Database, kind: str, name: str) -> tuple[str, str]:
    token = new_secret()
    invite = new_secret()[:10]
    with db.SessionLocal() as s:
        s.add(
            Viewer(id=str(uuid4()), kind=kind, name=name, token_hash=hash_secret(token), invite_code=invite)
        )
        s.commit()
    return token, invite


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    cv = sub.add_parser("create-viewer")
    cv.add_argument("--kind", choices=["fleet", "family"], required=True)
    cv.add_argument("--name", required=True)
    args = ap.parse_args()
    db = Database(get_settings().database_url)
    db.create_all()
    token, invite = create_viewer(db, args.kind, args.name)
    print(f"viewer token (shown once): {token}\ninvite code: {invite}")


if __name__ == "__main__":
    main()
