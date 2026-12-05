"""Case attachments on real PostgreSQL + MinIO test bucket: upload rules, access per role, audit."""

import hashlib
import io
import os
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from dotenv import dotenv_values
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import storage
from app.core.config import settings
from app.core.db import get_db
from app.main import create_app
from app.models.access import AuditEvent
from app.models.cases import Attachment
from tests.api.helpers import H, auth, doctor, err, vessel_row

JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 100
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 100
PDF = b"%PDF-1.7\n" + b"x" * 100
MP4 = b"\x00\x00\x00\x18ftypisom" + b"\x00" * 100


@pytest.fixture(autouse=True)
def test_bucket(monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    """Separate bucket (TEST_S3_BUCKET), emptied before each test; never the dev bucket."""
    name = os.environ.get("TEST_S3_BUCKET") or dotenv_values(".env").get("TEST_S3_BUCKET")
    if not name:
        pytest.skip("TEST_S3_BUCKET not set")
    assert name != settings.s3_bucket, "TEST_S3_BUCKET must differ from S3_BUCKET"
    monkeypatch.setattr(settings, "s3_bucket", name)
    storage.ensure_bucket(name)
    client = storage._client()
    for o in client.list_objects(name, recursive=True):
        client.remove_object(name, o.object_name)
    yield name


@pytest.fixture
def client(db: Session) -> Iterator[TestClient]:
    app = create_app()

    def _db() -> Iterator[Session]:
        yield db

    app.dependency_overrides[get_db] = _db
    with TestClient(app) as c:
        yield c


@pytest.fixture
def vessel(db: Session) -> uuid.UUID:
    return vessel_row(db)


@pytest.fixture
def medic(db: Session, vessel: uuid.UUID) -> H:
    return auth(db, "SITE_MEDIC", vessel)


def _draft(client: TestClient, medic: H) -> str:
    r = client.post("/v1/cases/drafts", headers=medic)
    assert r.status_code == 201, r.text
    return str(r.json()["data"]["id"])


def _up(client: TestClient, h: H, cid: str, data: bytes, category: str, name: str = "f") -> Any:
    files = {"file": (name, io.BytesIO(data), "application/octet-stream")}
    return client.post(f"/v1/cases/{cid}/attachments", files=files,
                       data={"category": category}, headers=h)  # fmt: skip


def _objects(bucket: str) -> list[str]:
    return [o.object_name for o in storage._client().list_objects(bucket, recursive=True)]


def test_upload_list_download_with_checksum(client: TestClient, medic: H, test_bucket: str) -> None:
    cid = _draft(client, medic)
    r = _up(client, medic, cid, JPEG, "PHOTO", "luka kaki.jpg")
    assert r.status_code == 201, r.text
    a = r.json()["data"]
    assert (a["category"], a["content_type"], a["size_bytes"]) == ("PHOTO", "image/jpeg", len(JPEG))
    assert a["sha256"] == hashlib.sha256(JPEG).hexdigest() and a["file_name"] == "luka kaki.jpg"
    assert _objects(test_bucket) == [f"cases/{cid}/{a['id']}"]
    rows = client.get(f"/v1/cases/{cid}/attachments", headers=medic).json()["data"]
    assert [x["id"] for x in rows] == [a["id"]]
    got = client.get(f"/v1/cases/{cid}/attachments/{a['id']}/content", headers=medic)
    assert got.status_code == 200 and got.content == JPEG
    assert got.headers["content-type"] == "image/jpeg"
    assert got.headers["x-content-type-options"] == "nosniff"
    assert got.headers["content-disposition"].startswith("attachment;")


@pytest.mark.parametrize(
    ("data", "category"),
    [(PDF, "PHOTO"), (b"<html><script>", "DOCUMENT"), (JPEG, "VIDEO"), (MP4, "DOCUMENT")],
)
def test_type_comes_from_content_not_name(
    client: TestClient, medic: H, data: bytes, category: str, test_bucket: str
) -> None:
    cid = _draft(client, medic)
    r = _up(client, medic, cid, data, category, "foto.jpg")
    assert err(r) == (422, "ATTACHMENT_TYPE_NOT_ALLOWED")
    assert _objects(test_bucket) == []


def test_size_and_count_limits(
    client: TestClient, medic: H, monkeypatch: pytest.MonkeyPatch, test_bucket: str
) -> None:
    cid = _draft(client, medic)
    monkeypatch.setattr(settings, "attachment_max_bytes_document", 50)
    assert err(_up(client, medic, cid, PDF, "DOCUMENT")) == (413, "ATTACHMENT_TOO_LARGE")
    monkeypatch.setattr(settings, "attachment_max_per_case", 1)
    assert _up(client, medic, cid, PNG, "PHOTO").status_code == 201
    assert err(_up(client, medic, cid, PNG, "PHOTO")) == (422, "ATTACHMENT_LIMIT_REACHED")
    assert len(_objects(test_bucket)) == 1


def test_access_per_role(client: TestClient, db: Session, medic: H, vessel: uuid.UUID) -> None:
    cid = _draft(client, medic)
    aid = _up(client, medic, cid, JPEG, "PHOTO").json()["data"]["id"]
    url = f"/v1/cases/{cid}/attachments"
    for role in ("ADMIN", "VIEWER"):  # Admin: no RME content; Viewer: no patient identity
        h = auth(db, role)
        assert err(client.get(url, headers=h)) == (403, "FORBIDDEN_ROLE")
        assert err(client.get(f"{url}/{aid}/content", headers=h)) == (403, "FORBIDDEN_ROLE")
    other = auth(db, "SITE_MEDIC", vessel_row(db))
    assert err(client.get(url, headers=other)) == (404, "NOT_FOUND")  # other vessel: no leak
    _, doc_h = doctor(db, duty=None)
    assert err(client.get(url, headers=doc_h)) == (404, "NOT_FOUND")  # not assigned


def test_locked_case_and_delete_rules(client: TestClient, db: Session, medic: H) -> None:
    cid = _draft(client, medic)
    aid = _up(client, medic, cid, JPEG, "PHOTO").json()["data"]["id"]
    alarm = auth(db, "ALARM_CENTER")
    fill = {"patient": {"name": "[Pasien]"}, "geo": {"site_name": "[Site]"}}
    assert client.patch(f"/v1/cases/{cid}", json=fill, headers=medic).status_code == 200
    sub = client.post(f"/v1/cases/{cid}/actions", json={"action": "SUBMIT_ASSESSMENT"},
                      headers=medic)  # fmt: skip
    assert sub.status_code == 200
    # Submitted: Site Medic can no longer add or delete; Alarm Center needs to claim first.
    assert err(_up(client, medic, cid, PNG, "PHOTO")) == (422, "CASE_LOCKED")
    url = f"/v1/cases/{cid}/attachments/{aid}"
    assert err(client.delete(url, headers=medic)) == (422, "CASE_LOCKED")
    assert err(_up(client, alarm, cid, PNG, "PHOTO")) == (422, "CASE_LOCKED")
    client.post(f"/v1/cases/{cid}/actions", json={"action": "CLAIM"}, headers=alarm)
    mine = _up(client, alarm, cid, PDF, "DOCUMENT").json()["data"]["id"]
    assert err(client.delete(url, headers=alarm)) == (403, "NOT_OWNER")
    assert client.delete(f"/v1/cases/{cid}/attachments/{mine}", headers=alarm).status_code == 200
    ids = [
        x["id"] for x in client.get(f"/v1/cases/{cid}/attachments", headers=alarm).json()["data"]
    ]
    assert ids == [aid]
    row = db.get(Attachment, uuid.UUID(mine))
    assert row is not None and row.deleted_at is not None  # soft delete


def test_download_is_audited_without_content(client: TestClient, db: Session, medic: H) -> None:
    cid = _draft(client, medic)
    aid = _up(client, medic, cid, JPEG, "PHOTO").json()["data"]["id"]
    client.get(f"/v1/cases/{cid}/attachments/{aid}/content", headers=medic)
    a = db.scalar(select(AuditEvent).where(AuditEvent.action == "ATTACHMENT_DOWNLOADED"))
    assert a is not None and a.details == {"attachment_id": aid}


def test_object_removed_when_db_write_fails(
    client: TestClient, medic: H, monkeypatch: pytest.MonkeyPatch, test_bucket: str
) -> None:
    from app.services import case_service

    cid = _draft(client, medic)

    def boom(*_: Any, **__: Any) -> None:
        raise RuntimeError("db down")

    monkeypatch.setattr(case_service, "_audit", boom)
    assert err(_up(client, medic, cid, JPEG, "PHOTO")) == (500, "INTERNAL_ERROR")
    assert _objects(test_bucket) == []  # no orphan object left behind
