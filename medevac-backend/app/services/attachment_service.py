"""Case attachments (P1.02, REQUIREMENTS SM-31): photos, videos, documents in object storage.

Upload flow: access check -> read with a size cap while hashing (SHA-256) -> file type from the
content (magic bytes), never from the name or the client's header -> put object -> one DB
transaction (row + case event + work log + audit + outbox). If the DB step fails, the object is
removed again. Who may do what: see `_can_read` / `_can_upload`.
"""

import hashlib
import io
import uuid
from datetime import UTC, datetime
from typing import BinaryIO

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth.deps import Principal
from app.core import storage
from app.core.config import settings
from app.core.errors import AppError
from app.domain.state_machines import editable_by_site_medic
from app.models.cases import Attachment, Case
from app.repositories import cases as case_repo
from app.services import case_service as cases
from app.services.case_service import EventTime

Category = str  # PHOTO | VIDEO | DOCUMENT

# Readers of attachments (ROLE-08). Admin never reads RME content (rule 3); Viewer never sees
# patient identity, and photos can show it.
READERS = ("SITE_MEDIC", "ALARM_CENTER", "DOCTOR", "PJ_KLINIK")


def _limit(category: Category) -> int:
    return {
        "PHOTO": settings.attachment_max_bytes_photo,
        "VIDEO": settings.attachment_max_bytes_video,
        "DOCUMENT": settings.attachment_max_bytes_document,
    }[category]


def sniff(head: bytes) -> tuple[Category, str] | None:
    """(category, content type) from the first bytes, or None when not an allowed type.
    Photos: JPEG, PNG, WebP, HEIC/HEIF. Videos: MP4, MOV. Documents: PDF."""
    if head.startswith(b"\xff\xd8\xff"):
        return "PHOTO", "image/jpeg"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "PHOTO", "image/png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "PHOTO", "image/webp"
    if head.startswith(b"%PDF-"):
        return "DOCUMENT", "application/pdf"
    if head[4:8] == b"ftyp":  # ISO base media: brand tells HEIC photo vs MP4/MOV video
        brand = head[8:12]
        if brand in (b"heic", b"heix", b"heim", b"heis", b"mif1", b"msf1"):
            return "PHOTO", "image/heic"
        if brand == b"qt  ":
            return "VIDEO", "video/quicktime"
        if brand in (b"isom", b"iso2", b"mp41", b"mp42", b"avc1", b"M4V ", b"3gp4", b"3gp5"):
            return "VIDEO", "video/mp4"
    return None


def _can_read(p: Principal) -> None:
    assert p.scope is not None
    if p.scope.role_code not in READERS:
        raise AppError(403, "FORBIDDEN_ROLE", "Role tidak berwenang melihat lampiran")


def _can_upload(p: Principal, case: Case) -> None:
    """Site Medic while the case is editable by them; Alarm Center until Closed."""
    assert p.scope is not None
    role = p.scope.role_code
    if role == "SITE_MEDIC":
        if not editable_by_site_medic(case.operational_status, case.workflow):
            raise AppError(
                422, "CASE_LOCKED", f"Kasus tidak dapat diubah (status: {case.operational_status})"
            )
    elif role == "ALARM_CENTER":
        if case.operational_status in ("NEW", "CLOSED"):
            raise AppError(422, "CASE_LOCKED", "Klaim kasus dulu; kasus Closed tidak dapat diubah")
    else:
        raise AppError(403, "FORBIDDEN_ROLE", "Role tidak berwenang mengunggah lampiran")


def _read_capped(src: BinaryIO, cap: int) -> tuple[bytes, str]:
    """Read at most `cap` bytes (413 beyond) and hash on the way.
    ponytail: buffered in memory (<= video cap, 200 MB default); stream to a temp file or use
    presigned PUT if larger videos or many parallel uploads appear."""
    h = hashlib.sha256()
    buf = io.BytesIO()
    while chunk := src.read(1024 * 1024):
        if buf.tell() + len(chunk) > cap:
            raise AppError(
                413, "ATTACHMENT_TOO_LARGE", f"File melebihi batas {cap // 1_000_000} MB"
            )
        h.update(chunk)
        buf.write(chunk)
    return buf.getvalue(), h.hexdigest()


def list_for_case(db: Session, p: Principal, case_id: uuid.UUID) -> list[Attachment]:
    _can_read(p)
    cases.visible_case(db, p, case_id)
    return list(
        db.scalars(
            select(Attachment)
            .where(Attachment.case_id == case_id, Attachment.deleted_at.is_(None))
            .order_by(Attachment.created_at.desc())
        )
    )


def upload(
    db: Session,
    p: Principal,
    case_id: uuid.UUID,
    src: BinaryIO,
    file_name: str,
    category: Category,
    caption: str | None,
    when: EventTime | None,
) -> Attachment:
    _can_read(p)
    case = cases.visible_case(db, p, case_id, lock=True)  # lock: count + insert stay consistent
    _can_upload(p, case)
    active = db.scalar(
        select(func.count())
        .select_from(Attachment)
        .where(Attachment.case_id == case_id, Attachment.deleted_at.is_(None))
    )
    if (active or 0) >= settings.attachment_max_per_case:
        raise AppError(
            422,
            "ATTACHMENT_LIMIT_REACHED",
            f"Maksimal {settings.attachment_max_per_case} lampiran per kasus",
        )
    data, sha = _read_capped(src, _limit(category))
    if not data:
        raise AppError(422, "VALIDATION_ERROR", "File kosong")
    kind = sniff(data[:32])
    if kind is None or kind[0] != category:
        raise AppError(
            422, "ATTACHMENT_TYPE_NOT_ALLOWED", "Jenis file tidak diizinkan untuk kategori ini"
        )

    att_id = uuid.uuid4()
    key = f"cases/{case_id}/{att_id}"
    storage.put(key, io.BytesIO(data), len(data), kind[1])
    try:
        att = Attachment(
            id=att_id,
            case_id=case_id,
            category=category,
            file_name=file_name[:200] or "file",
            content_type=kind[1],
            size_bytes=len(data),
            sha256=sha,
            storage_key=key,
            caption=caption,
            event_at=when.at if when else None,
            uploaded_by=p.user.id,
        )
        db.add(att)
        now = EventTime(datetime.now(UTC), "SYSTEM")
        info = {"attachment_id": str(att_id), "category": category}
        cases._event(db, p, case, "ATTACHMENT_ADDED", now, None, info)
        role = p.scope.role_code if p.scope else ""
        log_type = "ASSESSMENT_UPDATE" if role == "SITE_MEDIC" else "ALARM_CENTER_REVIEW"
        cases._work_log(db, p, case, log_type, f"Lampiran ditambahkan ({category.lower()}).", now)
        cases._audit(db, p, case, "ATTACHMENT_UPLOADED", info)
        case_repo.add_outbox(db, "case.attachment_added", "case", case.id, info)
        db.commit()
    except BaseException:
        # No row points to the object: remove it. The session rolls back when the request ends.
        storage.remove(key)
        raise
    db.refresh(att)
    return att


def get_for_download(
    db: Session, p: Principal, case_id: uuid.UUID, att_id: uuid.UUID
) -> Attachment:
    _can_read(p)
    case = cases.visible_case(db, p, case_id)
    att = db.get(Attachment, att_id)
    if att is None or att.case_id != case_id or att.deleted_at is not None:
        raise AppError(404, "NOT_FOUND", "Lampiran tidak ditemukan")
    # Every download leaves a trace (who saw which file), never the file content.
    cases._audit(db, p, case, "ATTACHMENT_DOWNLOADED", {"attachment_id": str(att_id)})
    db.commit()
    return att


def delete(db: Session, p: Principal, case_id: uuid.UUID, att_id: uuid.UUID) -> None:
    """Soft delete by the uploader while they may still upload to the case."""
    _can_read(p)
    case = cases.visible_case(db, p, case_id, lock=True)
    att = db.get(Attachment, att_id, with_for_update={"of": Attachment})
    if att is None or att.case_id != case_id or att.deleted_at is not None:
        raise AppError(404, "NOT_FOUND", "Lampiran tidak ditemukan")
    if att.uploaded_by != p.user.id:
        raise AppError(403, "NOT_OWNER", "Hanya pengunggah yang dapat menghapus lampiran")
    _can_upload(p, case)
    att.deleted_at = datetime.now(UTC)
    att.deleted_by = p.user.id
    info = {"attachment_id": str(att_id)}
    now = EventTime(att.deleted_at, "SYSTEM")
    cases._event(db, p, case, "ATTACHMENT_REMOVED", now, None, info)
    cases._audit(db, p, case, "ATTACHMENT_DELETED", info)
    db.commit()
