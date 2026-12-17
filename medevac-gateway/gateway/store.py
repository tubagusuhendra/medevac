"""Local archive and delivery queue (docs/specs/GATEWAY_CONTEC.md B8, B11): one SQLite file in a
volume. A message is ACKed only after its row is committed, so a restart or an API outage loses
nothing; delivered rows stay as the raw archive.

Retention (spec open question 8): `prune` deletes DELIVERED rows older than INGEST_ARCHIVE_HOURS.
PENDING, FAILED and UNKNOWN_DEVICE rows are never pruned (undelivered data and review samples). A
message is in MEDSA (monitor_readings, monitor_waveforms) once DELIVERED; this raw copy is a backup.
SQLite keeps the freed pages and reuses them, so the file stops growing at the size of the retention
window instead of shrinking; no VACUUM (it locks the file and needs as much free disk as the file).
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
CREATE INDEX IF NOT EXISTS ix_messages_received ON messages (received_at);  -- retention pruning
"""


# ORDER BY next_at keeps the query on the partial index ix_messages_due. With ORDER BY id SQLite
# (no ANALYZE stats) scanned the whole archive: 13 s on 140k rows / 1 GB on server dev, holding the
# lock, so ACKs waited and the monitor sent in 10-17 s bursts (live waveform 15-36 s behind).
DUE_SQL = (
    "SELECT id, received_at, sender_ip, vessel_code, device_external_id, source_event_id, raw,"
    " sha256, attempts FROM messages"
    " WHERE status = 'PENDING' AND next_at <= ? ORDER BY next_at, id LIMIT ?"
)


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
            rows = self.db.execute(DUE_SQL, (now, limit)).fetchall()
        return [Row(*r) for r in rows]

    def delivered(self, id_: int) -> None:
        self._set(id_, "DELIVERED", None, 0)

    def failed(self, id_: int, error: str) -> None:
        self._set(id_, "FAILED", error, 0)

    def retry(self, id_: int, error: str, next_at: float) -> None:
        self._set(id_, "PENDING", error, next_at)

    def prune(self, older_than_iso: str, limit: int = 2000) -> int:
        """Delete up to `limit` DELIVERED rows received before `older_than_iso` (ISO 8601 UTC).
        Small batches: the lock is held per batch, so ACKs are never kept waiting for long."""
        with self.lock:
            cur = self.db.execute(
                "DELETE FROM messages WHERE id IN (SELECT id FROM messages"
                " WHERE status = 'DELIVERED' AND received_at < ? ORDER BY received_at LIMIT ?)",
                (older_than_iso, limit),
            )
            return cur.rowcount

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
