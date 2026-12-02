from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Values from env / `.env` (see `.env.example`). No defaults: missing = fail at startup."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str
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

    # TODO(SOP): MARK_READY guard is provisional (TECHNICAL.md §11).
    mark_ready_requires_consultation_done: bool


settings = Settings()
