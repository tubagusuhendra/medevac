from pydantic import BaseModel, Field

from app.core.request_id import request_id_ctx


class ErrorDetail(BaseModel):
    field: str | None = None
    message: str


class ErrorBody(BaseModel):
    code: str
    message: str
    details: list[ErrorDetail] = []


class PageMeta(BaseModel):
    """Cursor pagination for every list. `total`/`counts` are filled on the first page only
    (request without `cursor`), so polling later pages costs no extra count query."""

    next_cursor: str | None = None
    limit: int
    total: int | None = Field(None, description="Baris sesuai filter, semua halaman")
    counts: dict[str, int] | None = Field(
        None,
        description="Jumlah per grup/chip untuk filter yang sama, tanpa filter grup",
    )


class ApiResponse[T](BaseModel):
    success: bool = True
    request_id: str
    data: T | None = None
    meta: PageMeta | None = None
    error: ErrorBody | None = None


def ok[T](data: T, meta: PageMeta | None = None) -> ApiResponse[T]:
    return ApiResponse[T](request_id=request_id_ctx.get(), data=data, meta=meta)
