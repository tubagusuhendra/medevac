"""Synthetic cases for local/staging demos (CLAUDE.md rule 13: synthetic data only).

Run after `python -m seed`:  `uv run python -m seed_cases [N]`   (default 60, max 500)

Goes through the same services as the API (intake -> case -> actions), so events, audit rows and
outbox rows are real. Idempotent per run: skips if the database already has cases, unless
`--force` is given. Names, phones and complaints are placeholders.
"""

import random
import sys
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.auth.deps import Principal
from app.core.db import SessionLocal
from app.models.access import User, UserRoleScope, Vessel
from app.services import case_service as svc
from app.services.case_service import ActionData, EventTime, IntakeData

COMPLAINTS = [
    "[Sintetis] Nyeri dada saat bekerja di dek",
    "[Sintetis] Luka robek di tangan akibat tali",
    "[Sintetis] Demam tinggi dan menggigil sejak semalam",
    "[Sintetis] Jatuh dari tangga, nyeri punggung",
    "[Sintetis] Sesak napas ringan",
    "[Sintetis] Mual muntah berulang",
    "[Sintetis] Cedera kaki tertimpa beban",
    "[Sintetis] Sakit kepala hebat dan pusing",
]
CONDITIONS = ["CRITICAL", "NEEDS_DOCTOR", "STABLE"]
INCIDENTS = ["INJURY", "ILLNESS", "POISONING", "OTHER"]
PRIORITIES = ["RED", "YELLOW", "GREEN"]
# Share of cases left in each stage, so every queue filter has something to show.
STAGES = ["NEW", "NEW", "CLAIMED", "CLAIMED", "CLAIMED", "READY", "CLOSED", "CLOSED"]


def principal(db: Session, username: str) -> Principal:
    user = db.scalar(select(User).where(User.username == username))
    scope = (
        db.scalar(select(UserRoleScope).where(UserRoleScope.user_id == user.id)) if user else None
    )
    if user is None or scope is None:
        sys.exit(f"user '{username}' not found: run `uv run python -m seed` first")
    return Principal(user=user, session_id=uuid.uuid4(), scope=scope)


def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    force = "--force" in sys.argv
    n = min(int(args[0]) if args else 60, 500)
    rng = random.Random(42)  # same data every run

    with SessionLocal() as db:
        if not force and db.scalar(text("SELECT EXISTS (SELECT 1 FROM cases)")):
            print("seed_cases: cases already exist, skipped (use --force to add more)")
            return
        vessels = list(db.scalars(select(Vessel).where(Vessel.active).order_by(Vessel.code)))
        if not vessels:
            sys.exit("no vessels: run `uv run python -m seed` first")
        alarm = principal(db, "alarm1")
        now = datetime.now(UTC)
        made = 0
        for i in range(n):
            vessel = vessels[i % len(vessels)]
            # Spread reports over the last ~3 days, oldest first.
            at = now - timedelta(minutes=(n - i) * 45 + rng.randint(0, 20))
            when = EventTime(at, "REPORTED")
            report, _ = svc.create_intake(
                db,
                alarm,
                IntakeData(
                    channel=rng.choice(["PHONE", "RADIO"]),
                    vessel_id=None if i % 11 == 0 else vessel.id,  # some stay unconfirmed
                    case_id=None,
                    condition=rng.choice(CONDITIONS),
                    incident_types=sorted(rng.sample(INCIDENTS, k=rng.choice([1, 1, 2]))),
                    complaint=rng.choice(COMPLAINTS),
                    patient_hint=None,
                    reporter_name="[Pelapor sintetis]",
                    callback_phone=f"+62-000-{rng.randint(100, 999)}",
                    incident_at=at - timedelta(minutes=10),
                    reported=when,
                ),
                f"seed-cases-{uuid.uuid4()}",
            )
            if i % 11 == 0:
                made += 1  # left as an unlinked report: shows the "kapal belum terkonfirmasi" row
                continue
            stage = STAGES[i % len(STAGES)]
            case = svc.create_case(
                db, alarm, report.id, vessel.id, rng.choice(PRIORITIES), None, claim=stage != "NEW"
            )
            if stage in ("READY", "CLOSED"):
                svc.run_action(
                    db, alarm, case.id, ActionData("MARK_READY", None, EventTime(at, "SYSTEM"))
                )
            if stage == "CLOSED":
                svc.run_action(
                    db,
                    alarm,
                    case.id,
                    ActionData("CLOSE", "[Sintetis] Selesai ditangani", EventTime(at, "SYSTEM"),
                               follow_up="[Sintetis] Tidak ada tindak lanjut"),
                )  # fmt: skip
            made += 1
        print(f"seed_cases: {made} reports/cases created for {len(vessels)} vessels")


if __name__ == "__main__":
    main()
