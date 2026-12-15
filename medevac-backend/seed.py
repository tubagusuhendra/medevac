"""Synthetic dev seed (CLAUDE.md rule 13: synthetic data only). Idempotent: skips if vessels exist.

Run: `uv run python -m seed`. Password for every seeded user comes from SEED_USER_PASSWORD in .env.
Contents per Rancangan Teknis: 5 vessels, 6 roles, main + backup doctor, 2 devices per vessel,
referral facilities, evacuation assets. All names are placeholders.
"""

import os
import sys
from datetime import UTC, datetime, timedelta

from dotenv import dotenv_values
from pwdlib import PasswordHash
from sqlalchemy import Connection, text

from app.core.db import engine

NOW = datetime.now(UTC)
# Synthetic site names in the style of the web reference (case-medic-flow); not real assets.
VESSELS = [
    ("VSL-001", "Offshore Platform Alpha"),
    ("VSL-002", "Drilling Rig Bravo"),
    ("VSL-003", "Production Facility Delta"),
    ("VSL-004", "Support Vessel Merdeka"),
    ("VSL-005", "Remote Camp Mahakam"),
]

# PRIORITY, CASE_CLASSIFICATION, COMPANY, SITE_FACILITY_TYPE, LOCATION_SOURCE come from migration 010.
REF_CODES = [
    ("MEASURE", "BP_SYS", "Tekanan darah sistolik (mmHg)", 1),
    ("MEASURE", "BP_DIA", "Tekanan darah diastolik (mmHg)", 2),
    ("MEASURE", "HR", "Nadi (x/mnt)", 3),
    ("MEASURE", "SPO2", "SpO2 (%)", 4),
    ("MEASURE", "TEMP", "Suhu (°C)", 5),
    ("MEASURE", "RR", "Laju napas (x/mnt)", 6),
    ("MEASURE", "PAIN", "Skala nyeri (0-10)", 7),
    # TODO(SOP): referral facility types and capabilities to be confirmed by PJ Klinik.
    ("FACILITY_TYPE", "GENERAL_A", "RS Umum Kelas A", 1),
    ("FACILITY_TYPE", "GENERAL_B", "RS Umum Kelas B", 2),
    ("FACILITY_TYPE", "GENERAL_C", "RS Umum Kelas C", 3),
    ("FACILITY_TYPE", "SPECIALTY", "RS Khusus", 4),
    ("FACILITY_TYPE", "CLINIC", "Klinik", 5),
    ("FACILITY_CAPABILITY", "ICU", "ICU", 1),
    ("FACILITY_CAPABILITY", "TRAUMA", "Trauma", 2),
    ("FACILITY_CAPABILITY", "ORTHO_SURGERY", "Bedah ortopedi", 3),
    ("FACILITY_CAPABILITY", "HYPERBARIC", "Hiperbarik", 4),
    ("FACILITY_CAPABILITY", "BURNS", "Luka bakar", 5),
]

# username, full name, role, vessel index (None = all vessels)
USERS = [
    ("alarm1", "Maya Sari", "ALARM_CENTER", None),
    ("alarm2", "Rizky Hidayat", "ALARM_CENTER", None),
    ("dokter.utama", "Dr. Andi Pratama, Sp.JP", "DOCTOR", None),
    ("dokter.cadangan", "Dr. Rina Mahendra, Sp.B", "DOCTOR", None),
    ("pjklinik", "Dr. Faisal Hakim, Sp.EM", "PJ_KLINIK", None),
    ("admin", "Admin Sistem", "ADMIN", None),
    ("viewer", "Viewer Pertamina", "VIEWER", None),
    ("medic1", "Budi Hartono", "SITE_MEDIC", 0),
    ("medic2", "Dewi Lestari", "SITE_MEDIC", 1),
    ("medic3", "Agus Salim", "SITE_MEDIC", 2),
    ("medic4", "Sari Wulandari", "SITE_MEDIC", 3),
    ("medic5", "Teguh Santoso", "SITE_MEDIC", 4),
]


def ins(conn: Connection, table: str, **cols: object) -> object:
    names = ", ".join(cols)
    params = ", ".join(f":{k}" for k in cols)
    sql = f"INSERT INTO {table} ({names}) VALUES ({params}) RETURNING *"  # noqa: S608 - fixed names
    return conn.execute(text(sql), cols).scalar_one()


def seed(conn: Connection, password: str) -> None:
    pw_hash = PasswordHash.recommended().hash(password)
    vessel_ids = [ins(conn, "vessels", code=c, name=n, timezone="Asia/Jakarta") for c, n in VESSELS]
    for vid, (code, _) in zip(vessel_ids, VESSELS, strict=True):
        ins(conn, "vessel_contacts", vessel_id=vid, label="Anjungan", phone=f"+62-000-{code[-3:]}")
        for dtype, vendor, model in (
            ("MONITOR", "Contec", "CMS8000"),
            ("GPS", "[Vendor GPS]", "T1"),
        ):
            dev = ins(conn, "devices", vendor=vendor, model=model, type=dtype,
                      external_id=f"{code}-{dtype}")  # fmt: skip
            ins(conn, "device_assignments", device_id=dev, vessel_id=vid,
                installed_at=NOW - timedelta(days=30), verified_at=NOW - timedelta(days=29))  # fmt: skip

    for group, code, label, order in REF_CODES:
        ins(conn, "ref_codes", code_group=group, code=code, label=label, sort_order=order)

    user_ids: dict[str, object] = {}
    for username, name, role, vidx in USERS:
        uid = ins(conn, "users", username=username, full_name=name, password_hash=pw_hash)
        user_ids[username] = uid
        ins(conn, "user_role_scopes", user_id=uid, role_code=role,
            vessel_id=None if vidx is None else vessel_ids[vidx], starts_at=NOW - timedelta(days=30))  # fmt: skip
        if role == "DOCTOR":
            conn.execute(text("INSERT INTO doctor_profiles (user_id) VALUES (:u)"), {"u": uid})

    shift_start = NOW.replace(hour=0, minute=0, second=0, microsecond=0)
    for username, duty in (("dokter.utama", "MAIN"), ("dokter.cadangan", "BACKUP")):
        ins(conn, "duty_shifts", doctor_id=user_ids[username], starts_at=shift_start,
            ends_at=shift_start + timedelta(days=30), duty_type=duty)  # fmt: skip

    for i, row in enumerate(
        [("RS Pusat Pertamina", "Jakarta", ["ICU", "TRAUMA"]),
         ("RS Premier Bintaro", "Tangerang Selatan", ["ICU", "TRAUMA", "ORTHO_SURGERY"]),
         ("RS Siloam", "Balikpapan", ["ICU", "BURNS"]),
         ("RSUD Terdekat", "Balikpapan", ["TRAUMA"]),
         ("Klinik Site Terdekat", "Samarinda", ["HYPERBARIC"])], start=1,
    ):  # fmt: skip
        name, city, caps = row
        rs = ins(conn, "referral_facilities", code=f"RS-00{i}", name=name,
                 facility_type="GENERAL_B", city=city, has_emergency=True, has_helipad=i == 2,
                 capabilities=caps, active=True)  # fmt: skip
        ins(conn, "referral_facility_contacts", facility_id=rs, name="IGD", phone=f"+62-000-90{i}")

    op = ins(conn, "asset_operators", code="OPR-001", name="Operator Aset Udara & Laut")
    ins(conn, "asset_operator_contacts", operator_id=op, name="Dispatcher", phone="+62-000-800")
    ins(conn, "transport_assets", operator_id=op, mode="HELICOPTER", registration="PK-XXX1",
        medical_level="ALS", capacity=2, night_capable=True)  # fmt: skip
    ins(conn, "transport_assets", operator_id=op, mode="BOAT", registration="KM-XXX2",
        medical_level="BLS", capacity=4)  # fmt: skip


def seed_gateway(conn: Connection) -> None:
    """Gateway registry for the seeded vessels and monitors (GATEWAY_CONTEC.md A3-A4); vessel N
    gets 203.0.113.(40+N) from TEST-NET-3. Idempotent, so it also fills an already seeded staging."""
    conn.execute(text(
        "INSERT INTO gateway_vessels (vessel_id) SELECT id FROM vessels WHERE code LIKE 'VSL-%' "
        "ON CONFLICT DO NOTHING; "
        "INSERT INTO gateway_vessel_ips (ip, vessel_id) "
        "SELECT ('203.0.113.' || (40 + right(code, 3)::int))::inet, id FROM vessels "
        "WHERE code ~ '^VSL-[0-9]{3}$' ON CONFLICT DO NOTHING; "
        "INSERT INTO gateway_devices (device_id) SELECT id FROM devices "
        "WHERE type = 'MONITOR' AND external_id LIKE 'VSL-%' ON CONFLICT DO NOTHING"
    ))  # fmt: skip


def main() -> None:
    password = os.environ.get("SEED_USER_PASSWORD") or dotenv_values(".env").get(
        "SEED_USER_PASSWORD"
    )
    if not password:
        sys.exit("SEED_USER_PASSWORD is not set in .env")
    with engine.begin() as conn:
        if conn.execute(text("SELECT EXISTS (SELECT 1 FROM vessels)")).scalar_one():
            print("seed: data already present, skipped")
        else:
            seed(conn, password)
            print(f"seed: {len(VESSELS)} vessels, {len(USERS)} users created")
        seed_gateway(conn)


if __name__ == "__main__":
    main()
