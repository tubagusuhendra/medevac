import uuid
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel

from app.core.errors import AppError
from app.core.request_id import resolve_request_id, uuid7
from app.core.response import ApiResponse, ok
from app.main import create_app


class EchoIn(BaseModel):
    n: int


@pytest.fixture
def client() -> TestClient:
    app: FastAPI = create_app()

    @app.get("/_ok", response_model=ApiResponse[dict[str, int]])
    def _ok() -> ApiResponse[dict[str, int]]:
        return ok({"n": 1})

    @app.post("/_echo")
    def _echo(body: EchoIn) -> ApiResponse[EchoIn]:
        return ok(body)

    @app.get("/_conflict")
    def _conflict() -> None:
        raise AppError(409, "CASE_ALREADY_CLAIMED", "Kasus sudah diambil operator lain")

    @app.get("/_boom")
    def _boom() -> None:
        raise RuntimeError("secret detail")

    return TestClient(app, raise_server_exceptions=False)


def assert_envelope(resp: httpx.Response, success: bool) -> dict[str, Any]:
    body = resp.json()
    assert set(body) == {"success", "request_id", "data", "meta", "error"}
    assert body["success"] is success
    assert body["request_id"] == resp.headers["x-request-id"]
    return body  # type: ignore[no-any-return]  # resp.json() is Any


def test_ok_envelope(client: TestClient) -> None:
    body = assert_envelope(client.get("/_ok"), True)
    assert body["data"] == {"n": 1} and body["error"] is None


def test_client_request_id_reused_when_valid(client: TestClient) -> None:
    rid = str(uuid.uuid4())
    assert client.get("/_ok", headers={"X-Request-ID": rid}).headers["x-request-id"] == rid


def test_invalid_client_request_id_replaced(client: TestClient) -> None:
    resp = client.get("/_ok", headers={"X-Request-ID": "not-a-uuid"})
    assert uuid.UUID(resp.headers["x-request-id"]).version == 7


def test_app_error(client: TestClient) -> None:
    resp = client.get("/_conflict")
    assert resp.status_code == 409
    assert assert_envelope(resp, False)["error"]["code"] == "CASE_ALREADY_CLAIMED"


def test_validation_error(client: TestClient) -> None:
    resp = client.post("/_echo", json={"n": "x"})
    assert resp.status_code == 422
    err = assert_envelope(resp, False)["error"]
    assert err["code"] == "VALIDATION_ERROR"
    assert err["details"][0]["field"] == "body.n"


def test_route_not_found(client: TestClient) -> None:
    resp = client.get("/nope")
    assert resp.status_code == 404
    assert assert_envelope(resp, False)["error"]["code"] == "NOT_FOUND"


def test_unhandled_error_hides_detail(client: TestClient) -> None:
    resp = client.get("/_boom")
    assert resp.status_code == 500
    body = assert_envelope(resp, False)
    assert body["error"]["code"] == "INTERNAL_ERROR"
    assert "secret" not in resp.text


def test_health_not_enveloped(client: TestClient) -> None:
    resp = client.get("/health")
    assert resp.json() == {"status": "ok"} and "x-request-id" in resp.headers


def test_uuid7_and_resolve() -> None:
    u = uuid.UUID(uuid7())
    assert u.version == 7 and u.variant == uuid.RFC_4122
    assert uuid.UUID(resolve_request_id("x" * 65)).version == 7


def test_access_log_has_path_status_and_no_query(
    client: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("INFO", logger="app.access")
    r = client.get("/_ok?nric=SECRET")
    rec = [x for x in caplog.records if x.name == "app.access"]
    assert len(rec) == 1
    assert rec[0].getMessage().startswith("GET /_ok 200 ")
    assert "SECRET" not in rec[0].getMessage()
    assert r.headers["x-request-id"]
    client.get("/health")
    assert len([x for x in caplog.records if x.name == "app.access"]) == 1  # /health not logged


def test_json_log_keeps_extra_counters() -> None:
    """The worker logs counters through `extra`; the formatter used to drop them, so a purge could
    not be seen in `docker compose logs`. Never put patient data in extra (rule 5)."""
    import io
    import json
    import logging

    from app.core.logging import JsonFormatter

    buf = io.StringIO()
    handler = logging.StreamHandler(buf)
    handler.setFormatter(JsonFormatter())
    log = logging.getLogger("probe.extra")
    log.addHandler(handler)
    log.setLevel("INFO")
    log.info("recordings tick", extra={"recordings": 0, "waveforms_purged": 12})
    entry = json.loads(buf.getvalue())
    assert (entry["msg"], entry["recordings"], entry["waveforms_purged"]) == (
        "recordings tick",
        0,
        12,
    )
    assert "args" not in entry and "name" not in entry  # LogRecord internals stay out
