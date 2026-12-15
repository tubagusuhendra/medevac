"""Read-only look at the gateway queue (/data/queue.sqlite3). Never writes, never prints HL7 unless
asked for one message by id (clinical data: only for debugging a specific message).

  python -m gateway.inspect_queue                 summary: counts, size, oldest pending, last hour
  python -m gateway.inspect_queue recent [N]      last N messages (metadata only), default 20
  python -m gateway.inspect_queue failed [N]      last N FAILED / UNKNOWN_DEVICE with the error
  python -m gateway.inspect_queue raw ID          the raw HL7 of one message (segments per line)
  python -m gateway.inspect_queue plan            query plans of the hot queries (must use an index)

Inside the container: docker compose ... exec gateway python -m gateway.inspect_queue
"""

import os
import sqlite3
import sys
import time

from gateway.store import DUE_SQL

PATH = os.environ.get("INGEST_QUEUE_PATH", "/data/queue.sqlite3")
META = "id, received_at, status, attempts, device_external_id, sender_ip, source_event_id, error"
RECENT_SQL = "SELECT " + META + " FROM messages ORDER BY id DESC LIMIT ?"  # noqa: S608 - constant
FAILED_SQL = (
    "SELECT " + META + " FROM messages"  # noqa: S608 - constant
    " WHERE status IN ('FAILED', 'UNKNOWN_DEVICE') ORDER BY id DESC LIMIT ?"
)


def connect() -> sqlite3.Connection:
    return sqlite3.connect(f"file:{PATH}?mode=ro", uri=True)


def table(raw: list[tuple[object, ...]], head: list[str]) -> None:
    rows = [["" if v is None else str(v) for v in r] for r in raw]
    w = [max([len(h)] + [len(r[i]) for r in rows]) for i, h in enumerate(head)]
    print("  ".join(h.ljust(w[i]) for i, h in enumerate(head)))
    for r in rows:
        print("  ".join(v[:80].ljust(min(w[i], 80)) for i, v in enumerate(r)))


def summary(db: sqlite3.Connection) -> None:
    size = os.path.getsize(PATH) + (
        os.path.getsize(PATH + "-wal") if os.path.exists(PATH + "-wal") else 0
    )
    print(f"file: {PATH}  {size / 1e6:.0f} MB (with WAL)")
    pages, free = (
        db.execute("pragma page_count").fetchone()[0],
        db.execute("pragma freelist_count").fetchone()[0],
    )
    print(f"pages: {pages}, free (reused, not returned to disk): {free}")
    table(
        db.execute("SELECT status, count(*) FROM messages GROUP BY status ORDER BY 1").fetchall(),
        ["status", "rows"],
    )
    old = db.execute("SELECT min(received_at) FROM messages WHERE status = 'PENDING'").fetchone()[0]
    print(f"oldest PENDING: {old or '-'}")
    hour = time.strftime("%Y-%m-%dT%H", time.gmtime(time.time() - 3600))
    n = db.execute("SELECT count(*) FROM messages WHERE received_at >= ?", (hour,)).fetchone()[0]
    print(f"received since {hour}:00 UTC: {n}")


def main(argv: list[str]) -> int:
    db = connect()
    cmd = argv[0] if argv else "summary"
    n = int(argv[1]) if len(argv) > 1 and argv[1].isdigit() else 20
    if cmd == "summary":
        summary(db)
    elif cmd == "recent":
        table(db.execute(RECENT_SQL, (n,)).fetchall(), META.split(", "))
    elif cmd == "failed":
        table(db.execute(FAILED_SQL, (n,)).fetchall(), META.split(", "))
    elif cmd == "raw" and len(argv) > 1:
        row = db.execute("SELECT raw FROM messages WHERE id = ?", (int(argv[1]),)).fetchone()
        print(row[0].replace("\r", "\n") if row else "not found")
    elif cmd == "plan":
        for name, q, a in (
            ("due (deliver loop)", DUE_SQL, (time.time(), 50)),
            (
                "prune (retention)",
                "SELECT id FROM messages WHERE status = 'DELIVERED' AND received_at < ?"
                " ORDER BY received_at LIMIT 2000",
                ("2000-01-01",),
            ),
        ):
            t = time.perf_counter()
            db.execute(q, a).fetchall()
            plan = "; ".join(r[3] for r in db.execute("EXPLAIN QUERY PLAN " + q, a))
            print(f"{name}: {(time.perf_counter() - t) * 1000:.1f} ms  plan: {plan}")
    else:
        print(__doc__)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
