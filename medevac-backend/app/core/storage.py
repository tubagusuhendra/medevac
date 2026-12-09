"""Object storage for case attachments (MinIO / any S3-compatible service, private bucket).

Only the API talks to the bucket: clients upload/download through endpoints that check access
first, so the bucket is never exposed. Config from `.env` (S3_*), no defaults in code.
"""

from collections.abc import Iterator
from functools import cache
from typing import BinaryIO

from minio import Minio
from minio.error import S3Error

from app.core.config import settings


@cache
def _client() -> Minio:
    return Minio(
        settings.s3_endpoint,
        access_key=settings.s3_access_key,
        secret_key=settings.s3_secret_key,
        secure=settings.s3_secure,
    )


def ensure_bucket(bucket: str | None = None) -> None:
    """Create the bucket if missing (idempotent). Called at startup and by tests."""
    name = bucket or settings.s3_bucket
    if not _client().bucket_exists(name):
        _client().make_bucket(name)


@cache
def _ready(bucket: str) -> None:
    ensure_bucket(bucket)  # once per process; lazy so the API starts even if storage is down


def put(key: str, data: BinaryIO, size: int, content_type: str) -> None:
    _ready(settings.s3_bucket)
    _client().put_object(settings.s3_bucket, key, data, size, content_type=content_type)


def remove(key: str) -> None:
    try:
        _client().remove_object(settings.s3_bucket, key)
    except S3Error:  # already gone: nothing to clean up
        pass


def stream(key: str, chunk: int = 64 * 1024) -> Iterator[bytes]:
    """Yield the object in chunks; the HTTP connection to the bucket is always released."""
    resp = _client().get_object(settings.s3_bucket, key)
    try:
        yield from resp.stream(chunk)
    finally:
        resp.close()
        resp.release_conn()
