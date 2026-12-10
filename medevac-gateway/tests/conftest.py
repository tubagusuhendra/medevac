"""Real PostgreSQL from TEST_DATABASE_URL (never SQLite). The schema belongs to medevac-backend, so
its migrations are applied first (upgrade only, never a wipe)."""

import os
import subprocess
from collections.abc import Iterator
from pathlib import Path

import pytest
from dotenv import dotenv_values
from sqlalchemy import Engine, create_engine

HERE = Path(__file__).resolve().parents[1]
BACKEND = HERE.parent / "medevac-backend"


def _test_url() -> str:
    url = os.environ.get("TEST_DATABASE_URL") or dotenv_values(HERE / ".env").get(
        "TEST_DATABASE_URL"
    )
    if not url:
        pytest.skip("TEST_DATABASE_URL not set")
    return url


UPGRADE = (
    "import sys; from alembic import command; from alembic.config import Config; "
    "c = Config('alembic.ini'); c.attributes['database_url'] = sys.argv[1]; "
    "command.upgrade(c, 'head')"
)


@pytest.fixture(scope="session")
def engine() -> Iterator[Engine]:
    url = _test_url()
    subprocess.run(  # noqa: S603
        ["uv", "run", "python", "-c", UPGRADE, url],  # noqa: S607
        cwd=BACKEND, check=True, capture_output=True,
    )  # fmt: skip
    eng = create_engine(url, connect_args={"options": "-c timezone=UTC"})
    yield eng
    eng.dispose()
