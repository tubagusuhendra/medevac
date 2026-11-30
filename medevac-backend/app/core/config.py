from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Values from env / `.env` (see `.env.example`). No defaults: missing = fail at startup."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str
    cors_origins: list[str]
    log_level: str


settings = Settings()
