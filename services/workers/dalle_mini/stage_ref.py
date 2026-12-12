"""Verify the staged Mini and VQGAN artifacts in place."""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from constants import (
    DEFAULT_G37_STAGE,
    MINI_REVISION,
    MINI_WEIGHT_FILE,
    MINI_WEIGHT_PUBLISHED_SHA256,
    MINI_WEIGHT_PUBLISHED_SIZE,
    VQGAN_REVISION,
    VQGAN_WEIGHT_FILE,
    VQGAN_WEIGHT_PUBLISHED_SHA256,
    VQGAN_WEIGHT_PUBLISHED_SIZE,
)
from errors import ArtifactError


def resolve_stage_dir(stage_dir: Optional[Path] = None) -> Path:
    path = Path(stage_dir) if stage_dir is not None else DEFAULT_G37_STAGE
    return path.expanduser().resolve()


def artifact_paths(stage_dir: Path) -> Dict[str, Path]:
    root = resolve_stage_dir(stage_dir)
    return {
        "root": root,
        "mini_dir": root / "dalle-mini" / MINI_REVISION,
        "vqgan_dir": root / "vqgan" / VQGAN_REVISION,
        "manifest": root / "stage-manifest.json",
        "weight_manifest": root / "weight-manifest.json",
        "hf_meta": root / "hf-primary-metadata.json",
    }


def stream_sha256_and_size(path: Path, chunk: int = 1024 * 1024) -> Tuple[str, int]:
    h = hashlib.sha256()
    nbytes = 0
    with path.open("rb") as f:
        while True:
            b = f.read(chunk)
            if not b:
                break
            nbytes += len(b)
            h.update(b)
    return h.hexdigest(), nbytes


def weights_present(stage_dir: Path) -> bool:
    paths = artifact_paths(stage_dir)
    return (paths["mini_dir"] / MINI_WEIGHT_FILE).is_file() and (
        paths["vqgan_dir"] / VQGAN_WEIGHT_FILE
    ).is_file()


def verify_checkpoint_hashes(stage_dir: Path) -> Dict[str, Any]:
    """Stream-verify complete SHA256 + exact size before any Flax deserialize."""
    from public_stage import verify
    try:
        verified_public_files = verify(stage_dir)
    except ValueError as error:
        raise ArtifactError(str(error)) from error
    paths = artifact_paths(stage_dir)
    pairs = [
        (
            "mini",
            paths["mini_dir"] / MINI_WEIGHT_FILE,
            MINI_WEIGHT_PUBLISHED_SHA256,
            MINI_WEIGHT_PUBLISHED_SIZE,
        ),
        (
            "vqgan",
            paths["vqgan_dir"] / VQGAN_WEIGHT_FILE,
            VQGAN_WEIGHT_PUBLISHED_SHA256,
            VQGAN_WEIGHT_PUBLISHED_SIZE,
        ),
    ]
    out: Dict[str, Any] = {"verified": True, "artifacts": {}, "stage_dir": str(paths["root"]), "public_artifact_inventory": verified_public_files}
    for name, path, pub_sha, pub_size in pairs:
        if not path.is_file():
            raise ArtifactError(f"{name} checkpoint missing: {path}")
        # public_stage.verify has already streamed every byte and checked SHA-256.
        # Reuse that verified inventory instead of reading the large weights twice.
        relative = str(path.relative_to(paths['root']))
        entries = [entry for entry in verified_public_files if entry['path'] == relative]
        if len(entries) != 1:
            raise ArtifactError('Missing or duplicate verified checkpoint entry: ' + relative)
        digest, nbytes = entries[0]['sha256'], entries[0]['bytes']
        match = digest == pub_sha and nbytes == pub_size
        out["artifacts"][name] = {
            "path": str(path),
            "local_sha256": digest,
            "published_sha256": pub_sha,
            "local_bytes": nbytes,
            "published_bytes": pub_size,
            "match": match,
        }
        if not match:
            out["verified"] = False
            raise ArtifactError(
                f"{name} checkpoint hash/size mismatch before deserialize: "
                f"sha256={digest} (want {pub_sha}), size={nbytes} (want {pub_size})"
            )
    return out


def published_weight_hashes() -> Dict[str, Dict[str, Any]]:
    return {
        "dalle-mini/flax_model.msgpack": {
            "published_sha256": MINI_WEIGHT_PUBLISHED_SHA256,
            "published_size_bytes": MINI_WEIGHT_PUBLISHED_SIZE,
        },
        "vqgan/flax_model.msgpack": {
            "published_sha256": VQGAN_WEIGHT_PUBLISHED_SHA256,
            "published_size_bytes": VQGAN_WEIGHT_PUBLISHED_SIZE,
        },
    }


def g37_stage_reference_note(stage_dir: Path) -> str:
    resolved = resolve_stage_dir(stage_dir)
    return (
        f"G42 references G37 staged artifacts at {resolved} by explicit local path; "
        "weights are not copied or committed into G42."
    )
