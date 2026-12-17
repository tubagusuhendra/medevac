from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Values from env / `.env` (see `.env.example`). No defaults: missing = fail at startup."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str
    # Per process (GO_LIVE.md §3): 2 API processes x (10 + 10) stay under max_connections.
    db_pool_size: int = 10
    db_max_overflow: int = 10
    cors_origins: list[str]
    log_level: str

    jwt_private_key_path: str
    jwt_kid: str
    jwt_issuer: str
    jwt_audience: str
    access_token_ttl_min: int
    refresh_token_ttl_days: int
    refresh_idle_hours: int
    cookie_secure: bool
    # Case location farther than this from the vessel's last position is flagged (GEO-50).
    geo_mismatch_km: float

    # Object storage for case attachments (MinIO / S3-compatible, private bucket). P1.02.
    s3_endpoint: str  # host:port, no scheme
    s3_access_key: str
    s3_secret_key: str
    s3_bucket: str
    s3_secure: bool
    # TODO(SOP): limits per category until Pertamina/PJ Klinik decide (NEXT_TICKETS Q7).
    attachment_max_bytes_photo: int
    attachment_max_bytes_video: int
    attachment_max_bytes_document: int
    attachment_max_per_case: int

    # Vital recording (docs/specs/VITAL_RECORDING.md VR-02, VR-04). TODO(SOP): PJ Klinik sets these.
    vital_recording_min_minutes: int
    vital_recording_max_minutes: int
    vital_recording_interval_seconds: int
    # Monitor data older than this shows "Data lama" in Assessment (GATEWAY_CONTEC, TODO(SOP) Q7).
    monitor_stale_after_seconds: int
    waveform_retention_hours: int = 24  # screen buffer, not RME; the worker deletes older packets
    # Raw monitor data (monitor_readings, ingest_events, gateway_rejections) older than this many
    # days is deleted by the worker, except readings saved into observations (MON-22).
    # 0 = keep forever.
    # TODO(SOP): number from PJ Klinik + Pertamina (VITAL_RECORDING open question 7, GO_LIVE B2).
    monitor_retention_days: int = Field(default=0, ge=0)
    # Monitor gateway (Contec HL7 -> JSON) authenticates with X-Api-Key; only its SHA-256 is stored.
    # shortcut: one key for all gateways; per-gateway keys managed by Admin = ADM-13.
    gateway_api_key_sha256: str
    # Password of users created by a master-data import; they must replace it at first login
    # (DATA_EXPORT_IMPORT IMP-12). Never logged, never in a file or API response.
    import_default_password: str = Field(min_length=12)
    import_max_bytes: int = 5_000_000  # IE-10
    import_max_rows: int = 20_000
    report_export_max_rows: int = 50_000  # RX-02: above this the export asks to narrow the period


settings = Settings()
