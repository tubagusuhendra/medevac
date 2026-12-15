"""Queue store: the delivery query must stay on the partial index, whatever the archive size."""

import re
import sqlite3
import time
from pathlib import Path

import pytest

from gateway.store import DUE_SQL, Row, Store


def test_due_uses_the_pending_index_not_a_scan_of_the_archive(tmp_path: Path) -> None:
    """Server dev, 15 Dec: `due()` scanned the whole 1 GB archive (13 s per call, lock held), ACKs
    waited and the monitor sent in 10-17 s bursts. The plan must search ix_messages_due."""
    s = Store(str(tmp_path / "q.sqlite3"))
    s.db.execute("BEGIN")
    for i in range(3000):
        status = "DELIVERED" if i < 2995 else "PENDING"
        r = Row(0, "2026-12-15T00:00:00+00:00", "ip", "V", "D", f"E{i}", "x" * 200, "a" * 64, 0)
        s.db.execute(
            "INSERT INTO messages (received_at, sender_ip, vessel_code, device_external_id,"
            " source_event_id, raw, sha256, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (r.received_at, r.sender_ip, r.vessel_code, r.device_external_id,
             r.source_event_id, r.raw, r.sha256, status),
        )  # fmt: skip
    s.db.execute("COMMIT")
    plan = " ".join(
        str(r) for r in s.db.execute("EXPLAIN QUERY PLAN " + DUE_SQL, (time.time(), 50))
    )
    assert "ix_messages_due" in plan and "SCAN messages" not in plan, plan
    assert [r.source_event_id for r in s.due(time.time(), 50)] == [
        f"E{i}" for i in range(2995, 3000)
    ]


def test_inspect_queue_reads_without_writing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """The how-to tool opens the queue read-only: a summary works, a write would fail."""
    from gateway import inspect_queue

    path = tmp_path / "queue.sqlite3"
    s = Store(str(path))
    s.add(
        Row(0, "2026-12-15T03:00:00+00:00", "ip", "V", "CONTEC1", "E1", "MSH|x", "a" * 64, 0),
        "PENDING",
    )
    monkeypatch.setattr(inspect_queue, "PATH", str(path))
    assert inspect_queue.main([]) == 0
    assert re.search(r"^PENDING +1 *$", capsys.readouterr().out, re.M)
    assert inspect_queue.main(["plan"]) == 0
    assert "ix_messages_due" in capsys.readouterr().out
    with pytest.raises(sqlite3.OperationalError):
        inspect_queue.connect().execute("DELETE FROM messages")
