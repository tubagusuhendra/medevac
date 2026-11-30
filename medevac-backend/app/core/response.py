from pydantic import BaseModel

from app.core.request_id import request_id_ctx


class ErrorDetail(BaseModel):
    field: str | None = None
    message: str


class ErrorBody(BaseModel):
    code: str
    message: str
    details: list[ErrorDetail] = []


class PageMeta(BaseModel):
    next_cursor: str | None = None
    limit: int


class ApiResponse[T](BaseModel):
    success: bool = True
    request_id: str
    data: T | None = None
    meta: PageMeta | None = None
    error: ErrorBody | None = None


def ok[T](data: T, meta: PageMeta | None = None) -> ApiResponse[T]:
    return ApiResponse[T](request_id=request_id_ctx.get(), data=data, meta=meta)
