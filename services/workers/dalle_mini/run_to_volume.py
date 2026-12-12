"""Plain helper run_to_volume(...) for shared Modal Mini service invocation.

Import of this module does NOT create Modal apps/volumes or launch cloud calls.
Use ``build_modal_app()`` (factory) only from an explicit operator entrypoint.

G42: mandatory fail-closed external review before any success publish.
"""

from __future__ import annotations

import json
import shutil
import tempfile
import time
from pathlib import Path
from typing import Any, Callable, Dict, Mapping, Optional, Union

from constants import (
    ARTIFACT_MOUNT_PATH,
    DEFAULT_G37_STAGE,
    PACKET,
    RESULT_MOUNT_PATH,
    TRANSPORT_SINGLE_PNG_NAME,
)
from errors import ArtifactError, DeadlineError, OutputReviewError
from output_review import review_images
from receipt_verify import verify_receipt_against_job
from runtime import (
    check_deadline,
    deadline_to_epoch,
    run,
    validate_request,
)
from stage_ref import resolve_stage_dir

ReviewHook = Callable[[Path, Mapping[str, Any]], Mapping[str, Any]]


def run_to_volume(
    prompt: str,
    seed: int,
    image_count: int,
    deadline_at: Union[str, int, float],
    run_id: str,
    attempt_id: str,
    volume: Any,
    *,
    model_id: str = "dalle-mini",
    stage_dir: Optional[Union[str, Path]] = None,
    results_root: Union[str, Path] = RESULT_MOUNT_PATH,
    jax_platforms: str = "cuda",
    policy_version: Optional[str] = None,
    review_hook: Optional[ReviewHook] = None,
    review_timeout_seconds: float = 30.0,
) -> Dict[str, str]:
    """Generate Mini output into an attempt-scoped volume path; return small ref.

    Parameters mirror shared Modal workers (stylegan / laion400m):
    absolute ``deadline_at`` (epoch float) preferred; ISO strings also accepted.

    ``image_count=1`` writes transport ``image.png`` + ``image_00.png`` + receipt.
    ``image_count=4`` is supported in-candidate but shared transport still reads
    one PNG — see multi-output-contract.md (Codex owns shared contract change).

    External review is mandatory: ``review_hook`` must authorize unchanged bytes
    for every PNG and return policy_version + artifact hash. Absence / rejection
    / timeout / hash mismatch → no success publish (destination removed, no commit).
    Never stamps pending-then-publish-as-ready.
    """
    if image_count != 1:
        raise ValueError("Initial serving supports exactly one Mini image")
    request = {
        "run_id": run_id,
        "attempt_id": attempt_id,
        "prompt": prompt,
        "seed": seed,
        "deadline_at": deadline_at,
        "image_count": image_count,
        "model_id": model_id,
    }
    validate_request(request, production=True)
    check_deadline(deadline_at, where="run_to_volume entry")

    if review_hook is None:
        raise OutputReviewError(
            "review_hook is required for run_to_volume success publish; "
            "Codex supplies the shared checker — no pending-then-ready stamp"
        )

    stage = resolve_stage_dir(stage_dir) if stage_dir else (
        Path(ARTIFACT_MOUNT_PATH) if Path(ARTIFACT_MOUNT_PATH).is_dir() else resolve_stage_dir(DEFAULT_G37_STAGE)
    )

    work = Path(tempfile.mkdtemp(prefix="g42-serve-"))
    destination: Optional[Path] = None
    try:
        out = work / "output"
        out.mkdir()
        result = run(
            request,
            out,
            stage_dir=stage,
            use_supervised_native=True,
            require_gpu=True,
            jax_platforms=jax_platforms,
            production=True,
        )
        receipt = json.loads(Path(result["receipt"]).read_text())
        image_paths = [Path(p) for p in result["images"]]

        verify_receipt_against_job(
            receipt,
            expected_run_id=run_id,
            expected_attempt_id=attempt_id,
            expected_prompt=prompt,
            expected_seed=seed,
            expected_image_count=image_count,
            image_paths=image_paths,
            expected_model_id=model_id,
        )

        binding = {
            "run_id": run_id,
            "attempt_id": attempt_id,
            "prompt": prompt,
            "seed": seed,
            "image_count": image_count,
            "model_id": model_id,
            "packet": PACKET,
        }
        if policy_version is not None:
            binding["requested_policy_version"] = policy_version

        # Fail-closed external review BEFORE any destination write / commit.
        review = review_images(
            image_paths,
            binding,
            review_hook=review_hook,
            timeout_seconds=review_timeout_seconds,
        )
        receipt["policy_allowed"] = True
        receipt["policy_version"] = review["policy_version"]
        receipt["output_review"] = review["output_review"]

        # Final deadline check AFTER review, BEFORE volume commit.
        check_deadline(deadline_at, where="after external review, before volume commit")

        destination = Path(results_root) / attempt_id
        destination.mkdir(parents=False, exist_ok=False)

        if image_count == 1:
            png_src = out / TRANSPORT_SINGLE_PNG_NAME
            if not png_src.is_file():
                png_src = image_paths[0]
            shutil.copyfile(str(png_src), str(destination / TRANSPORT_SINGLE_PNG_NAME))
            shutil.copyfile(str(image_paths[0]), str(destination / "image_00.png"))
        else:
            for p in image_paths:
                shutil.copyfile(str(p), str(destination / p.name))

        (destination / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")

        if time.time() >= deadline_to_epoch(deadline_at):
            shutil.rmtree(str(destination), ignore_errors=True)
            destination = None
            raise DeadlineError("Attempt deadline passed before volume commit")

        if volume is not None:
            volume.commit()

        return {"attempt_id": attempt_id, "packet": PACKET}
    except Exception:
        if destination is not None and destination.exists():
            shutil.rmtree(str(destination), ignore_errors=True)
        raise
    finally:
        shutil.rmtree(str(work), ignore_errors=True)

