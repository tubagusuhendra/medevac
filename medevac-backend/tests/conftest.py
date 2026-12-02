"""Integration fixtures on real PostgreSQL (TEST_DATABASE_URL). Never SQLite (TECHNICAL.md §8)."""

import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from dotenv import dotenv_values
from sqlalchemy import Connection, Engine, create_engine, make_url
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.db import UTC_SESSION

BACKEND = Path(__file__).resolve().parents[1]


def _test_url() -> str:
    url = os.environ.get("TEST_DATABASE_URL") or dotenv_values(BACKEND / ".env").get(
        "TEST_DATABASE_URL"
    )
    if not url:
        pytest.skip("TEST_DATABASE_URL not set")
    return url


@pytest.fixture(scope="session")
def engine() -> Iterator[Engine]:
    url = _test_url()
    if make_url(url).database == make_url(settings.database_url).database:
        pytest.exit("TEST_DATABASE_URL points at the dev database; refusing to wipe it", 2)
    cfg = Config(str(BACKEND / "alembic.ini"))
    cfg.attributes["database_url"] = url  # read by migrations/env.py
    command.downgrade(cfg, "base")
    command.upgrade(cfg, "head")
    eng = create_engine(url, connect_args=UTC_SESSION)
    yield eng
    eng.dispose()


@pytest.fixture
def conn(engine: Engine) -> Iterator[Connection]:
    """Each test runs in a transaction that is rolled back."""
    with engine.connect() as c:
        tx = c.begin()
        yield c
        tx.rollback()


@pytest.fixture
def db(conn: Connection) -> Iterator[Session]:
    """ORM session inside the test transaction; service `commit()` only releases a savepoint."""
    with Session(bind=conn, join_transaction_mode="create_savepoint") as s:
        yield s
