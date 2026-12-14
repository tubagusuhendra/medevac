from typing import Any

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.v1 import (
    admin,
    assignments,
    attachments,
    auth,
    cases,
    data_transfer,
    gateway,
    gateway_admin,
    master,
    reports,
    vital_recordings,
)
from app.core.config import settings
from app.core.errors import register_exception_handlers
from app.core.logging import setup_logging
from app.core.request_id import RequestIdMiddleware
from app.core.security import jwks, load_signing_key


def create_app() -> FastAPI:
    setup_logging(settings.log_level)
    load_signing_key()  # fail at startup, not on the first login, if the key is missing/unreadable
    app = FastAPI(title="Medevac API", version="0.1.0")
    register_exception_handlers(app)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["X-Request-ID", "Content-Disposition"],  # file names of exports
    )
    # Added last = outermost, so request_id is set before CORS/handlers and stays on every response.
    app.add_middleware(RequestIdMiddleware)

    @app.get("/health", include_in_schema=False)
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/.well-known/jwks.json", include_in_schema=False)
    def jwks_json() -> dict[str, list[dict[str, Any]]]:
        return jwks()

    app.include_router(auth.router)
    app.include_router(cases.router)
    app.include_router(assignments.router)
    app.include_router(master.router)
    app.include_router(reports.router)
    app.include_router(admin.router)
    app.include_router(attachments.router)
    app.include_router(vital_recordings.router)
    app.include_router(gateway.router)
    app.include_router(gateway_admin.router)
    app.include_router(data_transfer.router)

    return app


app = create_app()
