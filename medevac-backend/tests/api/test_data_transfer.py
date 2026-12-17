"""Master-data export/import per menu (DATA_EXPORT_IMPORT IE-14) on real PostgreSQL."""

import io
import uuid
import zipfile
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from openpyxl import Workbook, load_workbook
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.security import verify_password
from app.main import create_app
from app.models.access import AuditEvent, User
from app.services.data_transfer import MENUS

from .helpers import H, auth, err, vessel_row

BASE = "/v1/admin/data"
SECRETS = ("password", "hash", "token")


@pytest.fixture
def client(db: Session) -> Iterator[TestClient]:
    app = create_app()

    def _db() -> Iterator[Session]:
        yield db

    app.dependency_overrides[get_db] = _db
    with TestClient(app) as c:
        yield c


@pytest.fixture
def admin(db: Session) -> H:
    return auth(db, "ADMIN")


def _sheets(content: bytes) -> dict[str, list[tuple[Any, ...]]]:
    wb = load_workbook(io.BytesIO(content))
    return {ws.title: list(ws.iter_rows(values_only=True)) for ws in wb.worksheets}


def _book(menu: str, sheets: dict[str, list[list[Any]]], version: Any = 1) -> bytes:
    wb = Workbook()
    wb.remove(wb.active)  # type: ignore[arg-type]
    for name, rows in sheets.items():
        ws = wb.create_sheet(name)
        for r in rows:
            ws.append(r)
    m = wb.create_sheet("_manifest")
    m.append(["menu", menu])
    m.append(["schema_version", version])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _upload(client: TestClient, h: H, menu: str, data: bytes) -> Any:
    files = {"file": ("x.xlsx", data, "application/octet-stream")}
    return client.post(f"{BASE}/{menu}/imports", files=files, headers=h)


def _sheet(preview: dict[str, Any], name: str) -> dict[str, Any]:
    return next(s for s in preview["sheets"] if s["sheet"] == name)


def test_export_every_menu_no_secrets_and_audited(
    client: TestClient, db: Session, admin: H
) -> None:
    """EXP-01/02/07: each menu downloads, has _manifest, no secret column; export is audited."""
    for menu, sheets in MENUS.items():
        r = client.get(f"{BASE}/{menu}/export", headers=admin)
        assert r.status_code == 200, (menu, r.text)
        assert "attachment" in r.headers["content-disposition"]
        book = _sheets(r.content)
        assert {s.name for s in sheets} | {"_manifest"} == set(book)
        assert dict(book["_manifest"])["menu"] == menu
        for name, rows in book.items():
            assert not any(s in str(c).lower() for c in rows[0] for s in SECRETS), name
        t = _sheets(client.get(f"{BASE}/{menu}/template", headers=admin).content)
        assert "_help" in t and all(len(t[s.name]) == 1 for s in sheets)  # header only
    n = db.scalar(select(AuditEvent.id).where(AuditEvent.action == "EXPORT_MASTER").limit(1))
    assert n is not None


def test_non_admin_forbidden_and_unknown_menu(client: TestClient, db: Session) -> None:
    h = auth(db, "ALARM_CENTER")
    assert err(client.get(f"{BASE}/vessels/export", headers=h)) == (403, "FORBIDDEN_ROLE")
    assert err(_upload(client, h, "vessels", b"x")) == (403, "FORBIDDEN_ROLE")
    a = auth(db, "ADMIN")
    assert err(client.get(f"{BASE}/nope/export", headers=a)) == (404, "NOT_FOUND")


def test_round_trip_is_all_same(client: TestClient, db: Session, admin: H) -> None:
    """IMP-16 / IE-14: export then import unchanged = nothing new, nothing changed, every menu,
    on the synthetic seed (every master table has rows)."""
    import seed

    seed.seed(db.connection(), "seed-password-uji")
    seed.seed_gateway(db.connection())
    db.execute(
        text(
            "INSERT INTO ref_codes (code_group, code, label) VALUES ('MEASURE', 'HR', "
            "'HR') ON CONFLICT DO NOTHING"
        )
    )
    db.execute(text("INSERT INTO measure_code_map VALUES ('CONTEC_HL7', '1', 'HR', '/min')"))
    for menu in MENUS:
        data = client.get(f"{BASE}/{menu}/export", headers=admin).content
        p = _upload(client, admin, menu, data).json()["data"]
        assert not p["has_errors"], [s["errors"] for s in p["sheets"]]
        changed = [(s["sheet"], c) for s in p["sheets"] for c in s["changes"]]
        assert changed == [], (menu, changed)


def test_vessel_import_preview_then_apply(client: TestClient, db: Session, admin: H) -> None:
    """IMP-02/03/05/09: new vessel + its contact in one file; preview changes nothing."""
    code = f"VX-{uuid.uuid4().hex[:4].upper()}"
    data = _book(
        "vessels",
        {
            "vessels": [
                ["code", "name", "timezone", "active"],
                [code, "[Kapal X]", "Asia/Jakarta", True],
            ],
            "vessel_contacts": [
                ["vessel_code", "label", "phone"],
                [code, "Anjungan", "+62-000-77"],
            ],
        },
    )
    p = _upload(client, admin, "vessels", data).json()["data"]
    assert not p["has_errors"], p
    assert _sheet(p, "vessels")["new"] == 1 and _sheet(p, "vessel_contacts")["new"] == 1
    count = "SELECT count(*) FROM vessels WHERE code = :c"
    assert db.execute(text(count), {"c": code}).scalar() == 0  # dry-run only
    r = client.post(f"{BASE}/vessels/imports/{p['import_id']}/apply", headers=admin)
    assert r.status_code == 200, r.text
    assert db.execute(text(count), {"c": code}).scalar() == 1
    assert db.scalar(select(AuditEvent.id).where(AuditEvent.action == "IMPORT_MASTER"))
    # the preview is single-use
    again = client.post(f"{BASE}/vessels/imports/{p['import_id']}/apply", headers=admin)
    assert err(again) == (404, "NOT_FOUND")
    # second import: name changed -> CHANGED with old -> new
    data2 = _book(
        "vessels",
        {
            "vessels": [
                ["code", "name", "timezone", "active"],
                [code, "[Kapal Y]", "Asia/Jakarta", True],
            ],
        },
    )
    s = _sheet(_upload(client, admin, "vessels", data2).json()["data"], "vessels")
    assert s["changed"] == 1 and s["changes"][0]["fields"]["name"] == ["[Kapal X]", "[Kapal Y]"]


def test_errors_block_apply_and_nothing_changes(client: TestClient, db: Session, admin: H) -> None:
    """IMP-04/05/09/10: one bad row anywhere = no apply; errors carry Excel row + message."""
    code = f"VE-{uuid.uuid4().hex[:4].upper()}"
    data = _book(
        "vessels",
        {
            "vessels": [
                ["code", "name", "timezone", "active"],
                [code, "[Ok]", "Asia/Jakarta", True],
                ["VE-BAD", "[Bad]", "Europe/Paris", True],
                [code, "[Dup]", "Asia/Jakarta", True],
            ],
            "vessel_contacts": [["vessel_code", "label", "phone"], ["NOPE-1", "x", "+62-1"]],
        },
    )
    p = _upload(client, admin, "vessels", data).json()["data"]
    assert p["has_errors"]
    rows = {e["row"] for e in _sheet(p, "vessels")["errors"]}
    assert rows == {3, 4}  # bad timezone, duplicate key
    msg = _sheet(p, "vessel_contacts")["errors"][0]["message"]
    assert "belum ada" in msg
    r = client.post(f"{BASE}/vessels/imports/{p['import_id']}/apply", headers=admin)
    assert err(r) == (422, "IMPORT_HAS_ERRORS")
    assert (
        db.execute(text("SELECT count(*) FROM vessels WHERE code = :c"), {"c": code}).scalar() == 0
    )


def test_conflict_when_master_changed_since_validation(
    client: TestClient, db: Session, admin: H
) -> None:
    """IMP-15: master edited between Validasi and Terapkan -> 409, validate again."""
    data = client.get(f"{BASE}/vessels/export", headers=admin).content
    p = _upload(client, admin, "vessels", data).json()["data"]
    vessel_row(db)
    r = client.post(f"{BASE}/vessels/imports/{p['import_id']}/apply", headers=admin)
    assert err(r) == (409, "IMPORT_CONFLICT")


def test_new_user_gets_default_password_and_must_change(
    client: TestClient, db: Session, admin: H, monkeypatch: pytest.MonkeyPatch
) -> None:
    """IMP-12: no password column; the new user gets IMPORT_DEFAULT_PASSWORD + forced change."""
    from app.core.config import settings

    monkeypatch.setattr(settings, "import_default_password", "awal-impor-uji-1")
    vessel = vessel_row(db)
    vcode = db.execute(text("SELECT code FROM vessels WHERE id = :v"), {"v": vessel}).scalar()
    name = f"imp.{uuid.uuid4().hex[:6]}"
    data = _book(
        "users",
        {
            "users": [
                ["username", "full_name", "phone", "is_active"],
                [name, "[Impor]", None, True],
            ],
            "user_scopes": [
                ["username", "role_code", "vessel_code", "starts_at", "ends_at"],
                [name, "SITE_MEDIC", vcode, "2026-01-01T00:00:00+07:00", None],
            ],
        },
    )
    p = _upload(client, admin, "users", data).json()["data"]
    assert not p["has_errors"], p
    assert p["new_users"] == [name]
    assert (
        client.post(f"{BASE}/users/imports/{p['import_id']}/apply", headers=admin).status_code
        == 200
    )
    u = db.scalars(select(User).where(User.username == name)).one()
    assert u.must_change_password and verify_password("awal-impor-uji-1", u.password_hash)
    login = client.post("/v1/auth/login", json={"username": name, "password": "awal-impor-uji-1"})
    assert login.json()["data"]["user"]["must_change_password"] is True


def test_password_column_rejected(client: TestClient, admin: H) -> None:
    """IMP-11/12: unknown columns (password) refuse the file."""
    data = _book("users", {"users": [["username", "full_name", "password"], ["x1", "X", "p"]]})
    assert err(_upload(client, admin, "users", data)) == (422, "IMPORT_INVALID_FILE")


@pytest.mark.parametrize(
    ("data", "code"),
    [
        (b"not a zip", "IMPORT_INVALID_FILE"),
        (_book("devices", {"devices": [["vendor", "external_id"]]}), "IMPORT_WRONG_MENU"),
        (_book("vessels", {"vessels": [["code"]]}, version=99), "IMPORT_SCHEMA_VERSION"),
    ],
)
def test_bad_files(client: TestClient, admin: H, data: bytes, code: str) -> None:
    assert err(_upload(client, admin, "vessels", data)) == (422, code)


def test_macro_and_formula_refused(client: TestClient, admin: H) -> None:
    """IE-11: macro part and formula cells refused (formulas are never evaluated)."""
    good = _book("vessels", {"vessels": [["code", "name", "timezone"], ["VF-1", "=1+1", "x"]]})
    assert err(_upload(client, admin, "vessels", good)) == (422, "IMPORT_INVALID_FILE")
    buf = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(_book("vessels", {"vessels": [["code"]]}))) as src:
        with zipfile.ZipFile(buf, "w") as dst:
            for i in src.infolist():
                dst.writestr(i, src.read(i))
            dst.writestr("xl/vbaProject.bin", b"x")
    assert err(_upload(client, admin, "vessels", buf.getvalue())) == (422, "IMPORT_INVALID_FILE")


def test_export_neutralises_formula_text(client: TestClient, db: Session, admin: H) -> None:
    """EXP-05: a name that looks like a formula is written as text, not as a formula."""
    db.execute(
        text(
            "INSERT INTO vessels (code, name, timezone) "
            "VALUES ('VF-2', '=HYPERLINK(1)', 'Asia/Jakarta')"
        )
    )
    content = client.get(f"{BASE}/vessels/export", headers=admin).content
    ws = load_workbook(io.BytesIO(content))["vessels"]
    cell = next(c for row in ws.iter_rows() for c in row if c.value == "=HYPERLINK(1)")
    assert cell.data_type == "s"
