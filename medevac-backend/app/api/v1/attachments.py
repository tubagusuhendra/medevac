"""Case attachments (P1.02): list, upload (multipart), download (file stream), soft delete.

Downloads are a file response, not the JSON envelope (CLAUDE.md rule 16 exception). Role and
case visibility are checked in `attachment_service` on every call.
"""

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal
from urllib.parse import quote

from fastapi import APIRouter, File, Form, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from app.auth.deps import DbDep, PrincipalDep
from app.core import storage
from app.core.response import ApiResponse, ok
from app.services import attachment_service as svc
from app.services.case_service import EventTime

router = APIRouter(prefix="/v1", tags=["attachments"])
Uuid = uuid.UUID


class UploaderOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    full_name: str


class AttachmentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: Uuid
    case_id: Uuid
    category: Literal["PHOTO", "VIDEO", "DOCUMENT"]
    file_name: str
    content_type: str
    size_bytes: int
    sha256: str
    caption: str | None
    event_at: datetime | None = Field(description="Waktu foto/kejadian bila diisi")
    created_at: datetime = Field(description="Waktu unggah (sistem)")
    uploader: UploaderOut


ERRORS: dict[int | str, dict[str, Any]] = {
    403: {"description": "FORBIDDEN_ROLE / NOT_OWNER"},
    404: {"description": "NOT_FOUND (kasus di luar cakupan juga 404)"},
    413: {"description": "ATTACHMENT_TOO_LARGE"},
    422: {"description": "ATTACHMENT_TYPE_NOT_ALLOWED / ATTACHMENT_LIMIT_REACHED / CASE_LOCKED"},
}


@router.get("/cases/{case_id}/attachments", summary="Daftar lampiran kasus (metadata)")
def list_attachments(case_id: Uuid, p: PrincipalDep, db: DbDep) -> ApiResponse[list[AttachmentOut]]:
    return ok([AttachmentOut.model_validate(a) for a in svc.list_for_case(db, p, case_id)])


@router.post(
    "/cases/{case_id}/attachments",
    status_code=201,
    summary="Unggah lampiran (foto/video/dokumen)",
    description="Jenis file dicek dari isinya. Batas ukuran per kategori dan jumlah per kasus.",
    responses=ERRORS,
)
def upload_attachment(
    case_id: Uuid,
    p: PrincipalDep,
    db: DbDep,
    file: Annotated[UploadFile, File(description="Isi file")],
    category: Annotated[Literal["PHOTO", "VIDEO", "DOCUMENT"], Form(examples=["PHOTO"])],
    caption: Annotated[str | None, Form(max_length=200, examples=["Luka di tungkai kiri"])] = None,
    event_at: Annotated[datetime | None, Form(description="Waktu foto diambil")] = None,
) -> ApiResponse[AttachmentOut]:
    when = EventTime.resolve(event_at, "REPORTED") if event_at else None
    name = (file.filename or "file").replace("/", "_").replace("\\", "_")
    att = svc.upload(db, p, case_id, file.file, name, category, caption or None, when)
    return ok(AttachmentOut.model_validate(att))


@router.get(
    "/cases/{case_id}/attachments/{attachment_id}/content",
    summary="Unduh isi lampiran (file, bukan JSON)",
    response_class=StreamingResponse,
    responses={200: {"content": {"application/octet-stream": {}}}, **ERRORS},
)
def download_attachment(
    case_id: Uuid, attachment_id: Uuid, p: PrincipalDep, db: DbDep
) -> StreamingResponse:
    att = svc.get_for_download(db, p, case_id, attachment_id)
    return StreamingResponse(
        storage.stream(att.storage_key),
        media_type=att.content_type,
        headers={
            # Sniffed type + nosniff + attachment: a crafted file is never rendered as a page.
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(att.file_name)}",
            "Content-Length": str(att.size_bytes),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-store",
            "Content-Security-Policy": "default-src 'none'",
        },
    )


@router.delete(
    "/cases/{case_id}/attachments/{attachment_id}",
    summary="Hapus lampiran (oleh pengunggah, selama kasus bisa diubah)",
    responses=ERRORS,
)
def delete_attachment(
    case_id: Uuid, attachment_id: Uuid, p: PrincipalDep, db: DbDep
) -> ApiResponse[None]:
    svc.delete(db, p, case_id, attachment_id)
    return ok(None)
