"""Synthetic cases for local/staging demos (CLAUDE.md rule 13: synthetic data only).

Run after `python -m seed`:  `uv run python -m seed_cases [N]`   (default 24, max 200)

Every case goes through the same services as the API (draft -> PATCH sections -> actions), so the
status, workflow, timeline, work log and audit rows are real. Scenarios follow the web reference
(docs/design/prototype/prototype-logic.js SEED). Skips if cases exist, unless `--force` is given.
"""

import random
import sys
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.auth.deps import Principal
from app.core.db import SessionLocal
from app.models.access import User, UserRoleScope
from app.services import case_service as svc
from app.services.case_service import ActionData, EventTime

# (name, employee id, company, age, classification, priority, severity, events, vitals, field)
PATIENTS: list[dict[str, Any]] = [
    dict(
        name="Ahmad Suryanto",
        nip="PTM-08421",
        company="PHE",
        age=34,
        cls="TRAUMA",
        pri="P1",
        sev="CRITICAL",
        allergies="Penicillin",
        history="Hipertensi ringan",
        events="Terjatuh dari scaffolding ketinggian ±4m saat maintenance flare stack.",
        vital=("118", "90/60", "93", "26", "36.8", "ST elevation"),
        field=("Angin kencang, deck basah", "Ketinggian, angin", "Helideck tersedia"),
    ),
    dict(
        name="Slamet Riyadi",
        nip="PTM-09112",
        company="PDSI",
        age=41,
        cls="HEAT_STROKE",
        pri="P2",
        sev="OBSERVATION",
        events="Bekerja di area rig floor, pusing lalu kolaps sesaat.",
        vital=("108", "128/82", "97", "20", "38.9", "Normal"),
        field=("Suhu ambient 38°C, humidity tinggi", "Heat exposure", "Helideck tersedia"),
    ),
    dict(
        name="Hendra Wijaya",
        nip="PTM-07321",
        company="MEDCO",
        age=52,
        cls="CARDIAC",
        pri="P1",
        sev="CRITICAL",
        medications="Aspirin",
        history="Penyakit jantung koroner",
        events="Nyeri dada kiri menjalar ke lengan saat shift malam.",
        vital=("124", "150/95", "92", "24", "36.6", "ST elevation"),
        field=("Indoor control room", "-", "Jalan darat 40 menit"),
    ),
    dict(
        name="Rudi Prasetyo",
        nip="PTM-05510",
        company="CONTRACTOR",
        age=29,
        cls="OCCUPATIONAL_INJURY",
        pri="P3",
        sev="OBSERVATION",
        events="Tangan kiri terjepit pintu palka saat menutup.",
        vital=("88", "122/80", "99", "18", "36.7", "Normal"),
        field=("Laut tenang", "-", "Sandar di pelabuhan"),
    ),
    dict(
        name="Yusuf Pranata",
        nip="PTM-06601",
        company="PHE",
        age=45,
        cls="OTHER",
        pri="P4",
        sev="STABLE",
        events="Pusing ringan setelah kurang tidur.",
        vital=("76", "118/76", "99", "16", "36.5", "Normal"),
        field=("Cerah", "-", "Jalan darat"),
    ),
    dict(
        name="Fajar Nugroho",
        nip="PTM-07790",
        company="CPI",
        age=38,
        cls="RESPIRATORY",
        pri="P2",
        sev="OBSERVATION",
        history="Asma",
        events="Sesak napas setelah terpapar asap.",
        vital=("112", "130/85", "91", "28", "37.2", "Normal"),
        field=("Area mud pump berasap", "Paparan asap", "Helideck tersedia"),
    ),
    dict(
        name="Bambang Kusuma",
        nip="PTM-04412",
        company="EMCL",
        age=47,
        cls="CHEMICAL_EXPOSURE",
        pri="P2",
        sev="OBSERVATION",
        events="Percikan bahan kimia ke mata kanan saat transfer chemical.",
        vital=("96", "126/84", "98", "18", "36.9", "Normal"),
        field=("Area chemical storage", "Bahan korosif", "Jalan darat 25 menit"),
    ),
    dict(
        name="Imam Fauzi",
        nip="PTM-03358",
        company="PHE",
        age=33,
        cls="BURN_INJURY",
        pri="P1",
        sev="CRITICAL",
        events="Luka bakar lengan dan dada akibat flash fire kecil.",
        vital=("130", "100/65", "95", "24", "37.4", "Sinus tachycardia"),
        field=("Area separator", "Api, gas", "Helideck tersedia"),
    ),
]

# Where each scenario stops. Order matters: every queue filter and stage gets something to show.
SCENARIOS = [
    "ESCALATED",
    "NEW",
    "EVAC_EN_ROUTE",
    "RESOLVED_HANDOVER",
    "CLOSED",
    "PENDING_INFO",
    "INFO_RETURNED",
    "ASSIGNED",
    "DRAFT",
    "HANDOVER_STAGE",
    "RESOLVED_BY_AC",
    "NEW",
]


def principal(db: Session, username: str) -> Principal:
    user = db.scalar(select(User).where(User.username == username))
    scope = (
        db.scalar(select(UserRoleScope).where(UserRoleScope.user_id == user.id)) if user else None
    )
    if user is None or scope is None:
        sys.exit(f"user '{username}' not found: run `uv run python -m seed` first")
    return Principal(user=user, session_id=uuid.uuid4(), scope=scope)


def sections(p: dict[str, Any], site: str, rng: random.Random, at: datetime) -> dict[str, Any]:
    hr, bp, spo2, rr, temp, ekg = p["vital"]
    cond, risk, access = p["field"]
    return {
        "classification_code": p["cls"],
        "patient": {
            "name": p["name"], "employee_id": p["nip"], "company": p["company"], "age": p["age"],
            "has_allergies": "allergies" in p, "allergies": p.get("allergies"),
            "has_medications": "medications" in p, "medications": p.get("medications"),
            "past_history": p.get("history", "-"), "last_meal": "07:30 - Nasi",
            "events": p["events"],
        },
        "vital": {"hr": hr, "bp": bp, "spo2": spo2, "rr": rr, "temp": temp,
                  "ekg": [ekg] + ["Normal"] * 5},
        "geo": {
            "site_name": site, "facility_type": rng.choice(["OFFSHORE", "DRILLING_RIG",
                                                            "PRODUCTION_FACILITY"]),
            "source": "BROWSER_GPS", "lat": round(-5.4 - rng.random(), 4),
            "lng": round(112.7 + rng.random(), 4), "accuracy_m": rng.choice([8, 10, 12, 15]),
            "measured_at": at.isoformat(),
        },
        "field_situation": {
            "incident_at": (at - timedelta(minutes=8)).isoformat(), "condition": cond,
            "chronology": p["events"], "env_risk": risk, "evac_access": access,
        },
    }  # fmt: skip


def _backdate(db: Session, cid: uuid.UUID, t0: datetime) -> None:
    """shortcut: only the case clock moves back (SLA, "Xm lalu"); events keep the seed time
    because case_events is append-only and CREATE is always stamped now."""
    db.execute(text("UPDATE cases SET created_at = :t, updated_at = :t WHERE id = :c"),
               {"t": t0, "c": cid})  # fmt: skip
    db.commit()


def run(db: Session, p: Principal, cid: uuid.UUID, action: str, **kw: Any) -> None:
    now = EventTime(datetime.now(UTC), "SYSTEM")
    svc.run_action(db, p, cid, ActionData(action, kw.pop("reason", None), now, **kw))


def build(db: Session, scenario: str, pat: dict[str, Any], idx: int, rng: random.Random,
          users: dict[str, Principal], doctor_id: uuid.UUID) -> None:  # fmt: skip
    medic = users[f"medic{idx % 5 + 1}"]
    alarm, doc = users["alarm1" if idx % 2 == 0 else "alarm2"], users["dokter.utama"]
    now = datetime.now(UTC)
    # Old enough to show SLA breaches on open cases; finished ones are hours/days back.
    t0 = now - timedelta(minutes=rng.randint(10, 50) if scenario in ("NEW", "DRAFT") else
                         rng.randint(60, 60 * 30))  # fmt: skip

    case = svc.create_draft(db, medic)
    _backdate(db, case.id, t0)
    assert medic.scope is not None and case.vessel_id == medic.scope.vessel_id
    site = db.scalar(text("SELECT name FROM vessels WHERE id = :v"), {"v": case.vessel_id})
    svc.update_case(db, medic, case.id, sections(pat, site, rng, t0))
    if scenario == "DRAFT":
        return
    run(db, medic, case.id, "SUBMIT_ASSESSMENT")
    if scenario == "NEW":
        return
    run(db, alarm, case.id, "CLAIM")
    review = {"classification": pat["cls"], "priority": pat["pri"], "severity": pat["sev"],
              "review_notes": f"Case direview, priority {pat['pri']}."}  # fmt: skip
    svc.update_case(db, alarm, case.id, {"review": review})
    if scenario == "ASSIGNED":
        return
    if scenario in ("PENDING_INFO", "INFO_RETURNED"):
        svc.update_case(
            db,
            alarm,
            case.id,
            {"review": {"notes_for_site_medic": "Mohon lengkapi vital sign terbaru."}},
        )
        run(db, alarm, case.id, "REQUEST_INFO")
        if scenario == "INFO_RETURNED":
            svc.update_case(db, medic, case.id, {"vital": {"spo2": "96"}})
            run(db, medic, case.id, "SUBMIT_ASSESSMENT")
        return
    if scenario in ("RESOLVED_BY_AC", "CLOSED"):
        run(db, alarm, case.id, "RESOLVE")
        if scenario == "CLOSED":
            run(db, alarm, case.id, "CLOSE", reason="Istirahat, observasi oleh Site Medic.")
        return

    svc.update_case(db, alarm, case.id, {"review": {
        "assigned_doctor_id": str(doctor_id),
        "escalation_reason": "Perlu keputusan klinis dokter spesialis.",
        "notes_for_doctor": "Mohon review vital dan EKG."}})  # fmt: skip
    run(db, alarm, case.id, "ESCALATE")
    if scenario == "ESCALATED":
        return
    svc.update_case(db, doc, case.id, {"clinical": {
        "diagnosis_primary": "Dugaan " + pat["events"].split(" ")[0].lower() + " berat",
        "risk_level": "HIGH", "emergency_classification": "IMMEDIATE",
        "medication_instruction": "Stabilisasi sesuai protokol", "dose": "-",
        "evacuation_recommendation": "Evakuasi segera ke RS rujukan",
        "hospital_referral_recommendation": "RS Pusat Pertamina"}})  # fmt: skip
    run(db, doc, case.id, "SUBMIT_CLINICAL")
    svc.update_case(db, alarm, case.id, {"evacuation": {
        "type": "HELICOPTER", "from_location": site, "to_location": "RS Pusat Pertamina",
        "hospital": "RS Pusat Pertamina", "hospital_contact": "IGD +62-000-901",
        "eta": "45 menit", "pic": alarm.user.full_name}})  # fmt: skip
    run(db, alarm, case.id, "UPDATE_EVACUATION", evacuation_status="EN_ROUTE")
    if scenario == "EVAC_EN_ROUTE":
        return
    run(db, alarm, case.id, "UPDATE_EVACUATION", evacuation_status="PATIENT_PICKED_UP")
    if scenario == "HANDOVER_STAGE":
        return
    run(db, alarm, case.id, "CONFIRM_HANDOVER")


def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    force = "--force" in sys.argv
    n = min(int(args[0]) if args else 24, 200)
    rng = random.Random(42)  # same data every run

    with SessionLocal() as db:
        if not force and db.scalar(text("SELECT EXISTS (SELECT 1 FROM cases)")):
            print("seed_cases: cases already exist, skipped (use --force to add more)")
            return
        names = ["alarm1", "alarm2", "dokter.utama", *[f"medic{i}" for i in range(1, 6)]]
        users = {u: principal(db, u) for u in names}
        doctor_id = users["dokter.utama"].user.id
        for i in range(n):
            build(db, SCENARIOS[i % len(SCENARIOS)], PATIENTS[i % len(PATIENTS)], i, rng, users,
                  doctor_id)  # fmt: skip
        print(f"seed_cases: {n} cases created")


if __name__ == "__main__":
    main()
