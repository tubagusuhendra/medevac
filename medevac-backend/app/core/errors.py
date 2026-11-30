from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.request_id import request_id_ctx
from app.core.response import ApiResponse, ErrorBody, ErrorDetail


class AppError(Exception):
    def __init__(
        self, status: int, code: str, message: str, details: list[ErrorDetail] | None = None
    ) -> None:
        super().__init__(code)
        self.status = status
        self.code = code
        self.message = message
        self.details = details or []


# Generic HTTPException (routing, auth deps) -> stable code. Domain errors use AppError.
HTTP_CODES: dict[int, tuple[str, str]] = {
    401: ("UNAUTHENTICATED", "Belum login atau sesi berakhir"),
    403: ("FORBIDDEN_ROLE", "Tidak berwenang"),
    404: ("NOT_FOUND", "Data tidak ditemukan"),
    405: ("METHOD_NOT_ALLOWED", "Metode tidak diizinkan"),
}


def error_response(
    status: int, code: str, message: str, details: list[ErrorDetail] | None = None
) -> JSONResponse:
    body = ApiResponse[None](
        success=False,
        request_id=request_id_ctx.get(),
        error=ErrorBody(code=code, message=message, details=details or []),
    )
    return JSONResponse(status_code=status, content=body.model_dump(mode="json"))


def internal_error_response() -> JSONResponse:
    return error_response(500, "INTERNAL_ERROR", "Terjadi kesalahan pada server")


async def _app_error(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, AppError)
    return error_response(exc.status, exc.code, exc.message, exc.details)


async def _validation_error(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, RequestValidationError)
    details = [
        ErrorDetail(field=".".join(str(p) for p in e["loc"]), message=e["msg"])
        for e in exc.errors()
    ]
    return error_response(422, "VALIDATION_ERROR", "Input tidak valid", details)


async def _http_error(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, StarletteHTTPException)
    code, message = HTTP_CODES.get(exc.status_code, ("HTTP_ERROR", "Permintaan gagal"))
    resp = error_response(exc.status_code, code, message)
    if exc.headers:
        resp.headers.update(exc.headers)
    return resp


def register_exception_handlers(app: FastAPI) -> None:
    app.add_exception_handler(AppError, _app_error)
    app.add_exception_handler(RequestValidationError, _validation_error)
    app.add_exception_handler(StarletteHTTPException, _http_error)
