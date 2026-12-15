"""Export / import of master data per admin menu (docs/specs/DATA_EXPORT_IMPORT.md §3, §5).
Admin only. `{menu}` = the screen slug (vessels, devices, users, gateway-vessels, ...)."""

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.auth.deps import DbDep, Principal, require_role
from app.core.config import settings
from app.core.errors import AppError
from app.core.response import ApiResponse, ok
from app.services import data_transfer as svc

router = APIRouter(prefix="/v1/admin/data", tags=["data-transfer"])
Admin = Annotated[Principal, Depends(require_role("ADMIN"))]
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
FILE: dict[int | str, dict[str, Any]] = {200: {"content": {XLSX: {}}}}


class RowErrorOut(BaseModel):
    row: int = Field(description="Nomor baris di Excel")
    column: str | None
    message: str


class RowChangeOut(BaseModel):
    row: int
    key: str
    action: Literal["NEW", "CHANGED"]
    fields: dict[str, list[Any]] = Field(description="kolom -> [lama, baru]; kosong untuk Baru")


class SheetReportOut(BaseModel):
    sheet: str
    new: int
    changed: int
    same: int
    errors: list[RowErrorOut]
    changes: list[RowChangeOut]


class PreviewOut(BaseModel):
    import_id: uuid.UUID
    menu: str
    expires_at: datetime
    has_errors: bool = Field(description="true = Terapkan tidak bisa")
    sheets: list[SheetReportOut]
    new_users: list[str] = Field(description="User baru: bagikan password awal lewat kanal lain")


class AppliedOut(BaseModel):
    menu: str
    sheets: list[SheetReportOut]
    new_users: list[str]


class HistoryOut(BaseModel):
    action: Literal["EXPORT_MASTER", "IMPORT_MASTER"]
    at: datetime
    by: str
    sha256: str | None
    rows: dict[str, Any] | None


def _file(name: str, data: bytes) -> Response:
    return Response(
        data,
        media_type=XLSX,
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}",
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/{menu}/export", summary="Unduh semua data menu (.xlsx)", responses=FILE)
def export(menu: str, p: Admin, db: DbDep) -> Response:
    return _file(*svc.export(db, p, menu))


@router.get("/{menu}/template", summary="Unduh template kosong + petunjuk (.xlsx)", responses=FILE)
def template(menu: str, p: Admin, db: DbDep) -> Response:
    return _file(*svc.export(db, p, menu, template=True))


@router.post("/{menu}/imports", summary="Validasi file impor (pratinjau, belum mengubah data)")
def validate(
    menu: str, p: Admin, db: DbDep, file: Annotated[UploadFile, File(description=".xlsx")]
) -> ApiResponse[PreviewOut]:
    svc.sheets(menu)
    data = file.file.read(settings.import_max_bytes + 1)
    if len(data) > settings.import_max_bytes:
        raise AppError(422, "IMPORT_INVALID_FILE", "File lebih dari batas ukuran")
    return ok(PreviewOut.model_validate(svc.validate(db, p, menu, data)))


@router.post("/{menu}/imports/{import_id}/apply", summary="Terapkan impor yang sudah divalidasi")
def apply(menu: str, import_id: uuid.UUID, p: Admin, db: DbDep) -> ApiResponse[AppliedOut]:
    return ok(AppliedOut.model_validate(svc.apply(db, p, menu, import_id)))


@router.get("/{menu}/history", summary="Riwayat export/import menu ini")
def history(menu: str, _: Admin, db: DbDep) -> ApiResponse[list[HistoryOut]]:
    svc.sheets(menu)
    return ok([HistoryOut.model_validate(h) for h in svc.history(db, menu)])
