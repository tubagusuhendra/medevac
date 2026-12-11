"""Local archive and delivery queue (docs/specs/GATEWAY_CONTEC.md B8, B11): one SQLite file in a
volume. A message is ACKed only after its row is committed, so a restart or an API outage loses
nothing; delivered rows stay as the raw archive.

shortcut: no pruning, archive retention is open question 8. Add a periodic delete of DELIVERED
rows older than the agreed period when it is decided.
"""

import sqlite3
import threading
from dataclasses import dataclass

SCHEMA = """
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  received_at TEXT NOT NULL,            -- ISO 8601 UTC
  sender_ip TEXT NOT NULL,
  vessel_code TEXT NOT NULL,            -- from the sender IP (B2)
  device_external_id TEXT NOT NULL,     -- MSH-4
  source_event_id TEXT NOT NULL,        -- MSH-10
  raw TEXT NOT NULL,                    -- clinical data: never logged
  sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'DELIVERED', 'FAILED', 'UNKNOWN_DEVICE')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at REAL NOT NULL DEFAULT 0,      -- epoch seconds of the next delivery attempt
  error TEXT
);
CREATE INDEX IF NOT EXISTS ix_messages_due ON messages (next_at) WHERE status = 'PENDING';
"""


@dataclass(frozen=True)
class Row:
    id: int
    received_at: str
    sender_ip: str
    vessel_code: str
    device_external_id: str
    source_event_id: str
    raw: str
    sha256: str
    attempts: int


class Store:
    def __init__(self, path: str) -> None:
        self.db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")  # durable before the ACK
        self.db.executescript(SCHEMA)
        self.lock = threading.Lock()

    def add(self, r: Row, status: str) -> int:
        with self.lock:
            cur = self.db.execute(
                "INSERT INTO messages (received_at, sender_ip, vessel_code, device_external_id,"
                " source_event_id, raw, sha256, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (r.received_at, r.sender_ip, r.vessel_code, r.device_external_id,
                 r.source_event_id, r.raw, r.sha256, status),
            )  # fmt: skip
            return int(cur.lastrowid or 0)

    def due(self, now: float, limit: int) -> list[Row]:
        with self.lock:
            rows = self.db.execute(
                "SELECT id, received_at, sender_ip, vessel_code, device_external_id,"
                " source_event_id, raw, sha256, attempts FROM messages"
                " WHERE status = 'PENDING' AND next_at <= ? ORDER BY id LIMIT ?",
                (now, limit),
            ).fetchall()
        return [Row(*r) for r in rows]

    def delivered(self, id_: int) -> None:
        self._set(id_, "DELIVERED", None, 0)

    def failed(self, id_: int, error: str) -> None:
        self._set(id_, "FAILED", error, 0)

    def retry(self, id_: int, error: str, next_at: float) -> None:
        self._set(id_, "PENDING", error, next_at)

    def count(self, status: str) -> int:
        with self.lock:
            return int(
                self.db.execute(
                    "SELECT count(*) FROM messages WHERE status = ?", (status,)
                ).fetchone()[0]
            )

    def _set(self, id_: int, status: str, error: str | None, next_at: float) -> None:
        with self.lock:
            self.db.execute(
                "UPDATE messages SET status = ?, error = ?, next_at = ?, attempts = attempts + 1"
                " WHERE id = ?",
                (status, error, next_at, id_),
            )
