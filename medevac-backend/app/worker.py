"""Background worker: the vital recording job (VR-06). Run: `python -m app.worker`.

shortcut: a plain loop, one process. Outbox delivery (notifications, SSE) joins this loop when it is
built (VITAL_RECORDING.md C-8). Run only one worker; every tick is idempotent, so a restart is safe.
"""

import logging
import time
from datetime import UTC, datetime

from app.core.config import settings
from app.core.db import SessionLocal
from app.core.logging import setup_logging
from app.services import vital_recording_service

log = logging.getLogger("medevac.worker")


def main() -> None:
    setup_logging(settings.log_level)
    every = settings.vital_recording_interval_seconds
    log.info("worker started", extra={"interval_seconds": every})
    while True:
        started = time.monotonic()
        try:
            with SessionLocal() as db:
                n = vital_recording_service.run_recordings(db, datetime.now(UTC))
                purged = vital_recording_service.purge_waveforms(db, datetime.now(UTC))
                retained = vital_recording_service.purge_monitor_data(db, datetime.now(UTC))
            log.info(
                "recordings tick",
                extra={"recordings": n, "waveforms_purged": purged}
                | {f"{k}_purged": v for k, v in retained.items()},
            )  # counts only (rule 5)
        except Exception:
            log.exception("recordings tick failed")  # next tick retries; the job is idempotent
        time.sleep(max(1.0, every - (time.monotonic() - started)))


if __name__ == "__main__":
    main()
