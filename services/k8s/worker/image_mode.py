"""Run the production image-mode child as the unprivileged container user.

The pinned child recalculates the model-specific runtime digest. Unlike the
hosted supervisor, the container starts as uid 65534 and has no setuid rights.
"""
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time


def annotate(receipt):
    model = receipt["model_id"]
    if model == "vqgan-clip":
        receipt["runtime_profile_id"] = os.environ["OLD_MODELS_RUNTIME_ID"]
        if receipt["runtime_profile_id"] == "vqgan-clip-torch111-ampere-v1":
            receipt.setdefault("deviations", []).extend([
                "torch and torchvision built for CUDA 11.3 (+cu113) instead of the pinned 10.2 wheels",
                "PT_GNU_STACK executable bit cleared on torch shared objects",
            ])
    if model == "sd-1-4":
        receipt["deviations"] = [
            "torch built for CUDA 11.3 (+cu113) instead of the pinned 10.2 wheel",
            "PT_GNU_STACK executable bit cleared on torch shared objects",
        ]


def _sd14_inventory(root, target):
    # The historical child reads this path and independently verifies the
    # checkpoint. Do not claim mounted bytes from the manifest alone.
    inventory = []
    for name in ("sd-v1-4.ckpt", "clip-vit-large-patch14", "safety"):
        folder = root / name
        for path in sorted(folder.rglob("*")) if folder.is_dir() else [folder]:
            if path.is_symlink() or not path.is_file():
                raise ValueError("Invalid SD14 artifact")
            sha = hashlib.sha256()
            with path.open("rb") as stream:
                for chunk in iter(lambda: stream.read(8 * 1024 * 1024), b""):
                    sha.update(chunk)
            inventory.append({"path": str(path.relative_to(root)), "byte_size": path.stat().st_size,
                              "sha256": sha.hexdigest()})
    target.write_text(json.dumps(inventory))


def run_image(request, source, volume):
    if os.geteuid() != 65534:
        raise RuntimeError("Expected a non-root image worker")
    root = Path("/opt/image-to-image")
    started = time.monotonic()
    clean = {key: request[key] for key in
             ("model_id", "parameters", "prompt", "seed", "deadline_at", "run_id", "attempt_id")}
    clean["source_sha256"] = request["source_image_sha256"]
    if hashlib.sha256(source).hexdigest() != clean["source_sha256"]:
        raise ValueError("Source changed")
    with tempfile.TemporaryDirectory(prefix="image-") as temp:
        work = Path(temp)
        (work / "source.png").write_bytes(source)
        (work / "request.json").write_text(json.dumps(clean))
        env = {key: os.environ[key] for key in ("PATH", "LD_LIBRARY_PATH", "CUDA_VISIBLE_DEVICES",
               "NVIDIA_VISIBLE_DEVICES", "NVIDIA_DRIVER_CAPABILITIES", "LANG") if key in os.environ}
        env.update(HOME=temp, TMPDIR=temp, PYTHONPATH=str(root), TORCH_HOME="/opt/torch-cache",
                   HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", TOKENIZERS_PARALLELISM="false",
                   PYTHONNOUSERSITE="1", PYTHONDONTWRITEBYTECODE="1", OMP_NUM_THREADS="2",
                   MKL_NUM_THREADS="2", G41_STAGE_DIR="/opt/vqgan", G41_ALLOW_CUDA="1")
        if request["model_id"] == "sd-1-4":
            _sd14_inventory(Path("/opt/archive/sd14"), Path("/tmp/oldmodels-sd14-inventory.json"))
        if request["model_id"] == "laion400m":
            env["GIT_CONFIG_COUNT"] = "3"
            for index, name in enumerate(("latent-diffusion", "taming-transformers", "openai-clip")):
                env[f"GIT_CONFIG_KEY_{index}"] = "safe.directory"
                env[f"GIT_CONFIG_VALUE_{index}"] = "/opt/sources/" + name
        remaining = min(360 if request["model_id"] == "sdxl" else 280, request["deadline_at"] - time.time() - 3)
        if remaining <= 0:
            raise TimeoutError("Attempt expired")
        child = subprocess.Popen([sys.executable, str(root / "child.py"), temp], cwd=temp, env=env,
                                 start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            if child.wait(timeout=remaining) != 0:
                raise RuntimeError("Image child failed")
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait()
            raise
        receipt = json.loads((work / "receipt.json").read_text())
        png = (work / "image.png").read_bytes()
        if (receipt.get("source_image_sha256") != clean["source_sha256"] or
                receipt.get("output_sha256") != hashlib.sha256(png).hexdigest() or
                receipt.get("preset_id") != request["preset_id"] or
                any(receipt.get(k) != request[k] for k in ("model_id", "run_id", "attempt_id"))):
            raise ValueError("Image receipt does not match attempt")
        annotate(receipt)
        receipt.update(modal_image_id=os.environ["MODAL_IMAGE_ID"], container_digest=None,
                       total_function_seconds=time.monotonic() - started, network_blocked=True)
        if time.time() >= request["deadline_at"]:
            raise TimeoutError("Late image result")
        dest = Path("/results") / request["attempt_id"]
        dest.mkdir(exist_ok=False)
        (dest / "image.png").write_bytes(png)
        (dest / "receipt.json").write_text(json.dumps(receipt))
        volume.commit()
        return {"attempt_id": request["attempt_id"]}
