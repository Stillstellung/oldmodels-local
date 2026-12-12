"""G28 DeepDream curated source resolver (candidate; Codex owns integration)."""

from __future__ import annotations

import hashlib
import io
import os
import re
import stat
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping, Optional

try:
    from PIL import Image
except ImportError:  # pragma: no cover - reported in README / tests
    Image = None  # type: ignore

EXPECTED_WIDTH = 512
EXPECTED_HEIGHT = 512
MAX_UPLOAD_BYTES = 1024 * 1024
UPLOAD_ID_PATTERN = re.compile(r"upload-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")

# Pinned curated set — visitor IDs must match exactly; never paths/URLs.
CURATED: Mapping[str, dict] = {
    "deepdream-src-sky-01": {
        "filename": "deepdream-src-sky-01.jpg",
        "sha256": "34d7228badd5f8749f5609a18a610c5bb4a9e456cd3564c1636ffc3538ff7260",
        "byte_count": 47591,
        "label": "Clouds",
        "credit": "Clouds — Aammell / Wikimedia Commons, CC0 1.0. Center crop and resize.",
        "source": "https://commons.wikimedia.org/wiki/File:Clouds_in_the_sky_landscape.jpg",
        "license": "CC0-1.0",
        "alt": "Broad white clouds above a green field and a distant line of trees.",
    },
    "deepdream-src-foliage-01": {
        "filename": "deepdream-src-foliage-01.jpg",
        "sha256": "76a6651277b4e0112aebf6df3f70ddbfcdad68f8222de15d22dd0605a266bf1b",
        "byte_count": 96645,
        "label": "Blossoms",
        "credit": "Blossoms — Syced / Wikimedia Commons, CC0 1.0. Center crop and resize.",
        "source": "https://commons.wikimedia.org/wiki/File:Flowers_in_Guingamp_garden.jpg",
        "license": "CC0-1.0",
        "alt": "Pale pink blossoms on mossy branches, with leaves and branches behind them.",
    },
}


class SourceResolverError(ValueError):
    """Invalid ID, missing asset, integrity failure, or decode failure."""


@dataclass(frozen=True)
class ResolvedSource:
    source_id: str
    sha256: str
    width: int
    height: int
    label: str
    credit: str
    source: str
    license: str
    alt: str
    pixels_rgb: bytes  # contiguous RGB bytes, width*height*3


def _reject_pathlike(source_id: str) -> None:
    if not isinstance(source_id, str) or not source_id:
        raise SourceResolverError("source_id must be a non-empty string")
    # Never treat visitor input as a filesystem path or URL.
    if any(ch in source_id for ch in ("/", "\\", ":", "?", "#")):
        raise SourceResolverError("source_id must be a curated ID, not a path or URL")
    if ".." in source_id:
        raise SourceResolverError("source_id must not contain path traversal")
    if source_id not in CURATED:
        raise SourceResolverError(f"unknown source_id: {source_id!r}")


def load_bytes(source_id: str, asset_root: Path) -> tuple[bytes, dict]:
    """Load packaged JPEG bytes and verify SHA-256 before any decode."""
    _reject_pathlike(source_id)
    meta = CURATED[source_id]
    root = Path(asset_root)
    path = (root / meta["filename"]).resolve()
    try:
        path.relative_to(root.resolve())
    except ValueError as exc:
        raise SourceResolverError("resolved path escapes asset root") from exc
    if not path.is_file():
        raise SourceResolverError(f"packaged file missing: {meta['filename']}")
    data = path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest != meta["sha256"]:
        raise SourceResolverError(
            f"SHA-256 mismatch for {source_id}: got {digest}, expected {meta['sha256']}"
        )
    if len(data) != meta["byte_count"]:
        # Soft consistency with curation table; hash already failed would catch most cases.
        raise SourceResolverError(
            f"byte_count mismatch for {source_id}: got {len(data)}, expected {meta['byte_count']}"
        )
    return data, meta


def decode_rgb(data: bytes, *, expected_sha256: Optional[str] = None) -> tuple[bytes, int, int]:
    """Fully decode JPEG to RGB after integrity. Pillow required."""
    if Image is None:
        raise SourceResolverError("Pillow is not installed; cannot decode sources")
    if expected_sha256 is not None:
        digest = hashlib.sha256(data).hexdigest()
        if digest != expected_sha256:
            raise SourceResolverError("decode refused: SHA-256 mismatch before decode")
    with Image.open(io.BytesIO(data)) as im:
        im.load()  # full decode
        if im.size != (EXPECTED_WIDTH, EXPECTED_HEIGHT):
            raise SourceResolverError(
                f"unexpected dimensions {im.size[0]}x{im.size[1]}; "
                f"expected {EXPECTED_WIDTH}x{EXPECTED_HEIGHT}"
            )
        rgb = im.convert("RGB")
        pixels = rgb.tobytes()
    if len(pixels) != EXPECTED_WIDTH * EXPECTED_HEIGHT * 3:
        raise SourceResolverError("RGB pixel buffer length mismatch")
    return pixels, EXPECTED_WIDTH, EXPECTED_HEIGHT


def resolve_source(source_id: str, asset_root: Path) -> ResolvedSource:
    """
    Resolve a curated DeepDream source ID to pixels + provenance metadata.

    asset_root: deployment-configured directory containing the two packaged JPEGs
    (e.g. public/sources/deepdream). Injected for tests; never taken from visitors.
    """
    data, meta = load_bytes(source_id, asset_root)
    pixels, w, h = decode_rgb(data, expected_sha256=meta["sha256"])
    return ResolvedSource(
        source_id=source_id,
        sha256=meta["sha256"],
        width=w,
        height=h,
        label=meta["label"],
        credit=meta["credit"],
        source=meta["source"],
        license=meta["license"],
        alt=meta["alt"],
        pixels_rgb=pixels,
    )


def resolve_uploaded_source(source_id: str, path: Path, expected_sha: str, expected_size: int = 512) -> ResolvedSource:
    """Decode a private, server-normalized upload; never resolve an ID as a path.

    The coordinator supplies the local file only after checking the upload's
    owner. This worker verifies the same immutable bytes and bounded RGB shape.
    """
    if type(expected_size) is not int or expected_size not in (512, 1024):
        raise SourceResolverError('Upload size must be 512 or 1024')
    max_bytes = MAX_UPLOAD_BYTES if expected_size == 512 else 4 * MAX_UPLOAD_BYTES
    if not isinstance(source_id, str) or not UPLOAD_ID_PATTERN.fullmatch(source_id):
        raise SourceResolverError("Invalid upload source ID")
    if not isinstance(expected_sha, str) or not re.fullmatch(r"[0-9a-f]{64}", expected_sha):
        raise SourceResolverError("Invalid upload SHA-256")
    if Image is None:
        raise SourceResolverError("Pillow is not installed; cannot decode sources")
    try:
        # Reject symlinks and nonregular files; bounded reading also detects a
        # file growing after stat. The source ID never supplies this path.
        fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | getattr(os, "O_NOFOLLOW", 0))
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= max_bytes:
                raise SourceResolverError("Upload must be a regular file within the selected resolution byte limit")
            data = stream.read(max_bytes + 1)
        if not 0 < len(data) <= max_bytes:
            raise SourceResolverError("Upload exceeds selected resolution byte limit")
        if hashlib.sha256(data).hexdigest() != expected_sha:
            raise SourceResolverError("Upload SHA-256 mismatch before decode")
        # verify() checks PNG chunk integrity; reopen and load() fully decodes.
        with Image.open(io.BytesIO(data)) as im:
            if im.format != "PNG" or im.mode != "RGB" or im.size != (expected_size, expected_size) or getattr(im, "n_frames", 1) != 1:
                raise SourceResolverError("Upload must be a single RGB PNG matching selected resolution")
            im.verify()
        with Image.open(io.BytesIO(data)) as im:
            im.load()
            pixels = im.tobytes()
        if len(pixels) != expected_size * expected_size * 3:
            raise SourceResolverError("Upload RGB pixel buffer length mismatch")
    except SourceResolverError:
        raise
    except (OSError, ValueError, SyntaxError) as exc:
        raise SourceResolverError("Invalid uploaded PNG or private source file") from exc
    return ResolvedSource(source_id=source_id, sha256=expected_sha, width=expected_size, height=expected_size,
                          label="Your image", credit="User-provided private image", source=source_id,
                          license="user-provided", alt="Your uploaded image", pixels_rgb=pixels)


__all__ = [
    "CURATED",
    "EXPECTED_HEIGHT",
    "EXPECTED_WIDTH",
    "ResolvedSource",
    "SourceResolverError",
    "decode_rgb",
    "load_bytes",
    "resolve_source",
    "resolve_uploaded_source",
    "MAX_UPLOAD_BYTES",
]
