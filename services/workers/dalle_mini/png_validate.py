"""Strict PNG validation for Mini outputs (256×256 RGB, CRC/IDAT decode).

stdlib only — no Pillow required for admission checks.
"""

from __future__ import annotations

import struct
import zlib
from pathlib import Path
from typing import Tuple

from constants import EXPECTED_HEIGHT, EXPECTED_WIDTH, PNG_MAX_BYTES
from errors import ArtifactError


def _crc(data: bytes) -> int:
    return zlib.crc32(data) & 0xFFFFFFFF


def write_png_rgb(path: Path, width: int, height: int, rgb: bytes) -> None:
    """Minimal PNG writer (stdlib only) for fixture backend / decode path."""
    if len(rgb) != width * height * 3:
        raise ValueError("rgb length mismatch")
    raw = b"".join(b"\x00" + rgb[y * width * 3 : (y + 1) * width * 3] for y in range(height))
    compressed = zlib.compress(raw, 9)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", _crc(tag + data))

    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", compressed) + chunk(b"IEND", b"")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)


def validate_png_rgb_256(path: Path, *, max_bytes: int = PNG_MAX_BYTES) -> Tuple[int, int, int]:
    """Fully decode and validate a 256×256 8-bit RGB PNG.

    Returns (width, height, file_bytes). Raises ArtifactError on any failure.
    """
    path = Path(path)
    if not path.is_file():
        raise ArtifactError(f"PNG missing: {path}")
    data = path.read_bytes()
    nbytes = len(data)
    if nbytes < 57:
        raise ArtifactError(f"PNG truncated ({nbytes} bytes): {path}")
    if nbytes > max_bytes:
        raise ArtifactError(f"PNG oversized ({nbytes} > {max_bytes}): {path}")
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ArtifactError(f"bad PNG magic: {path}")

    offset = 8
    width = height = None
    idat = bytearray()
    saw_iend = False
    while offset + 8 <= len(data):
        length = struct.unpack(">I", data[offset : offset + 4])[0]
        tag = data[offset + 4 : offset + 8]
        chunk_start = offset + 4
        data_start = offset + 8
        data_end = data_start + length
        crc_end = data_end + 4
        if crc_end > len(data):
            raise ArtifactError(f"PNG chunk truncated ({tag!r}): {path}")
        chunk_data = data[data_start:data_end]
        declared_crc = struct.unpack(">I", data[data_end:crc_end])[0]
        if _crc(tag + chunk_data) != declared_crc:
            raise ArtifactError(f"PNG CRC mismatch for {tag!r}: {path}")
        if tag == b"IHDR":
            if length != 13:
                raise ArtifactError(f"bad IHDR length: {path}")
            width, height, bit_depth, color_type, comp, filt, inter = struct.unpack(
                ">IIBBBBB", chunk_data
            )
            if (width, height) != (EXPECTED_WIDTH, EXPECTED_HEIGHT):
                raise ArtifactError(
                    f"PNG dims {width}x{height} != {EXPECTED_WIDTH}x{EXPECTED_HEIGHT}: {path}"
                )
            if bit_depth != 8 or color_type != 2 or comp != 0 or filt != 0 or inter != 0:
                raise ArtifactError(
                    f"PNG must be 8-bit RGB non-interlaced (got {bit_depth}/{color_type}): {path}"
                )
        elif tag == b"IDAT":
            idat.extend(chunk_data)
        elif tag == b"IEND":
            saw_iend = True
            offset = crc_end
            break
        offset = crc_end

    if width is None or height is None:
        raise ArtifactError(f"PNG missing IHDR: {path}")
    if not idat:
        raise ArtifactError(f"PNG missing IDAT: {path}")
    if not saw_iend:
        raise ArtifactError(f"PNG missing IEND: {path}")

    try:
        raw = zlib.decompress(bytes(idat))
    except zlib.error as e:
        raise ArtifactError(f"PNG IDAT inflate failed: {path}: {e}") from e

    row_bytes = 1 + EXPECTED_WIDTH * 3
    expected_raw = row_bytes * EXPECTED_HEIGHT
    if len(raw) != expected_raw:
        raise ArtifactError(
            f"PNG raw size {len(raw)} != {expected_raw} (filter+RGB rows): {path}"
        )
    for y in range(EXPECTED_HEIGHT):
        if raw[y * row_bytes] != 0:
            # Accept filter type 0 only for admission simplicity (Mini writer uses 0).
            # Other filters would need Paeth reconstruction; reject for strict bound.
            raise ArtifactError(f"PNG row {y} uses non-None filter; rejected: {path}")

    return EXPECTED_WIDTH, EXPECTED_HEIGHT, nbytes
