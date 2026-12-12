"""Worker entrypoint: run one attempt, publish one result, exit.

Contract with the control service, which is the only caller:
  /request/request.json   the validated request (never unvalidated input)
  /request/source.png     private uploaded image, when the model takes one
  /results/<attempt_id>/  where image.png and receipt.json must appear
  OLD_MODELS_IMAGE_ID     provider image identity for the receipt

The per-model wrappers in services/workers/*/modal_runtime.py are called
unchanged. They already own deadline arithmetic, subprocess isolation, hash
verification and the receipt envelope, and every one of those behaviours is
asserted by a verifier on the Node side. Reimplementing them would create a
second source of truth. What this file does is translate one validated request
into the wrapper's argument list, and nothing else.

Exit status is the only signal the Job gives: zero means a result was
published, non-zero means it was not.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any, Callable

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

import modal_shim  # noqa: E402  (must be installed before any worker import)

modal_shim.install()

REQUEST_FILE = os.environ.get("OLD_MODELS_REQUEST_FILE", "/request/request.json")
SOURCE_FILE = os.environ.get("OLD_MODELS_SOURCE_FILE", "/request/source.png")
RESULTS_ROOT = Path(os.environ.get("OLD_MODELS_RESULTS_ROOT", "/results"))


def _source_png() -> bytes:
    path = Path(SOURCE_FILE)
    if not path.is_file():
        raise SystemExit("This model requires a private source image and none was mounted")
    # Docker and warm jobs provide one file. Large Kubernetes Secret
    # projections append numbered parts in the same private mount.
    data = path.read_bytes()
    for index in range(1, 6):
        part = path.with_name(f"{path.name}.{index}")
        if not part.is_file():
            break
        data += part.read_bytes()
    if len(data) > 4 * 1024**2:
        raise ValueError("Source exceeds worker limit")
    return data


# Each entry maps a validated request onto its wrapper's positional arguments.
# The shapes differ because the original functions differ; that is deliberate,
# since matching them exactly is what lets the wrappers stay untouched.
def _dcgan(request: dict[str, Any], volume: Any) -> Any:
    from services.workers.dcgan.modal_runtime import run_to_volume
    # The converter verifies the Torch7 digest before parsing. Its temporary
    # output lives only for this isolated attempt and is checked again on load.
    import subprocess
    result = subprocess.run([sys.executable, "/opt/dcgan/convert.py",
                             "/opt/models/dcgan/bedrooms_4_net_G.t7", "/tmp/netG.pt"],
                            capture_output=True, check=True, timeout=30)
    Path("/tmp/conversion.json").write_bytes(result.stdout)
    return run_to_volume(request["seed"], request["deadline_at"],
                         request["run_id"], request["attempt_id"], volume)


def _biggan(request: dict[str, Any], volume: Any) -> Any:
    from services.workers.biggan.modal_runtime import run_to_volume
    parameters = request["parameters"]
    return run_to_volume(request["seed"], parameters["class_id"], parameters["truncation"],
                         request["deadline_at"], request["run_id"], request["attempt_id"], volume,
                         parameters.get("secondary_class_id"), parameters.get("class_mix"),
                         parameters.get("tertiary_class_id"), parameters.get("tertiary_class_mix"))


def _early_neural(request: dict[str, Any], volume: Any) -> Any:
    from services.workers.early_neural.modal_runtime import run_to_volume
    return run_to_volume(request["model_id"], request["seed"], request["deadline_at"],
                         request["run_id"], request["attempt_id"], volume)


def _texture(request: dict[str, Any], volume: Any) -> Any:
    from services.workers.texture.modal_runtime import run_to_volume
    return run_to_volume(request["model_id"], _source_png(), request["source_image_sha256"],
                         request["seed"], request["deadline_at"],
                         request["run_id"], request["attempt_id"], volume)


def _deepdream(request: dict[str, Any], volume: Any) -> Any:
    """Two source shapes: the two committed exhibit images, addressed by id and
    resolved inside the container, or a private upload passed as bytes. Only the
    controls preset forwards caller-chosen parameters, matching
    modal_service.py::generate_deepdream."""
    from services.workers.deepdream.k8s_infer import run_to_volume, CONTROLS_PRESET, UPLOAD_ID
    source_id = request["source_image_id"]
    uploaded = UPLOAD_ID.fullmatch(source_id) is not None
    return run_to_volume(source_id, request["seed"], request["deadline_at"],
                         request["run_id"], request["attempt_id"], volume,
                         _source_png() if uploaded else None,
                         request.get("source_image_sha256") if uploaded else None,
                         request["parameters"] if request.get("preset_id") == CONTROLS_PRESET else None)


#: services/http/pix2pix-admission.mjs:17. Anything else is the facade preset.
PIX2PIX_EDGE_PRESETS = ("edges2cats-256-v1", "edges2shoes-256-v1", "edges2handbags-256-v1")


def _pix2pix(request: dict[str, Any], volume: Any) -> Any:
    """Two checkpoint families behind one model: the facade translator and the
    three edge translators, which live at different roots and have separate
    wrappers. Both take a drawing the visitor made, or, for facades only, the
    built-in label image the container already holds."""
    uploaded = request["source_image_id"].startswith("upload-")
    source = _source_png() if uploaded else None
    digest = request.get("source_image_sha256") if uploaded else None
    if request["preset_id"] in PIX2PIX_EDGE_PRESETS:
        from services.workers.pix2pix.edges_modal import run_edges_to_volume
        return run_edges_to_volume(request["preset_id"], request["source_image_id"], request["seed"],
                                   request["deadline_at"], request["run_id"], request["attempt_id"],
                                   volume, source, digest)
    from services.workers.pix2pix.modal_runtime import run_to_volume
    return run_to_volume(request["source_image_id"], request["seed"], request["deadline_at"],
                         request["run_id"], request["attempt_id"], volume, source, digest)


#: services/http/stylegan-admission.mjs:24. The other four presets take
#: caller-chosen style controls; this one takes only a seed.
STYLEGAN_FIXED_PRESET = "ffhq-1024-seeded-fixed-noise-v1"


def _stylegan(request: dict[str, Any], volume: Any) -> Any:
    """Five presets over four checkpoints, all seed-driven with no prompt.

    runner.py:27-31 requires the request to carry `parameters` for the four
    control presets and to omit the key entirely for the fixed one, so this
    passes None rather than an empty dict. The policy string comes from the
    wrapper's own rule, because the receipt is rejected without one.
    """
    from services.workers.stylegan.modal_runtime import run_to_volume, expected_policy_for
    preset = request["preset_id"]
    return run_to_volume(request["seed"], request["deadline_at"], request["run_id"],
                         request["attempt_id"], preset, volume,
                         expected_policy_for(preset),
                         None if preset == STYLEGAN_FIXED_PRESET else request["parameters"])


def _publish_policy_block(request: dict[str, Any], volume: Any) -> dict[str, Any]:
    """Record a refused image as a refusal.

    The wrappers signal this differently, by raising or by returning, and
    neither publishes anything. Both reach the visitor as "the worker could not
    finish this run" unless a receipt says otherwise, which is the same shape
    Stable Diffusion already writes.
    """
    published = RESULTS_ROOT / request["attempt_id"]
    published.mkdir(parents=True, exist_ok=True)
    (published / "receipt.json").write_text(json.dumps({"error_code": "policy_blocked"}))
    volume.commit()
    return {"attempt_id": request["attempt_id"], "error_code": "policy_blocked"}


def _dalle_mini(request: dict[str, Any], volume: Any) -> Any:
    """Run the pinned JAX child and the original byte-integrity review."""
    from serving import run_to_volume
    from integrity_review import review_file
    outcome = run_to_volume(request["prompt"], request["seed"], request["deadline_at"],
                            request["run_id"], request["attempt_id"], volume, review_hook=review_file)
    if isinstance(outcome, dict) and outcome.get("error_code") == "policy_blocked":
        return _publish_policy_block(request, volume)
    return outcome


def _disco(request: dict[str, Any], volume: Any) -> Any:
    """Disco Diffusion v5.4, 512x384. The wrapper supervises generation and the
    output review as two credential-free children of its own, and reaches for
    its modules by bare name, so /opt/disco has to be on the path the image
    sets rather than on one built here."""
    from services.workers.disco.modal_runtime import run_to_volume
    return run_to_volume(request["prompt"], request["seed"], request["deadline_at"],
                         request["run_id"], request["attempt_id"], volume)


def _ganbreeder(request, volume):
    from services.workers.ganbreeder.modal_runtime import run_to_volume
    return run_to_volume(request["parameters"], request["seed"], request["deadline_at"],
                         request["run_id"], request["attempt_id"], volume)


def _museum(request, volume):
    from services.workers.museum.production_runtime import run_to_volume
    return run_to_volume(request, volume)


def _laion(request, volume):
    from services.workers.laion400m.runtime import run_to_volume
    return run_to_volume(request["prompt"], request["seed"], request["deadline_at"],
                         request["run_id"], request["attempt_id"], volume)


def _sdxl(request, volume):
    if request["parameters"].get("refiner"):
        from services.workers.sdxl_refiner.runtime import run_to_volume
    else:
        from services.workers.sdxl.runtime import run_to_volume
    return run_to_volume(request["prompt"], request["seed"], request["deadline_at"],
                         request["run_id"], request["attempt_id"], volume, request["parameters"])


def _controlnet(request, volume):
    from services.workers.controlnet.runtime import run_to_volume
    outcome = run_to_volume(request["prompt"], _source_png(), request["source_image_sha256"],
                            request["seed"], request["deadline_at"], request["run_id"],
                            request["attempt_id"], volume, request["parameters"])
    if outcome.get("error_code") == "policy_blocked":
        return _publish_policy_block(request, volume)
    return outcome


def _vqgan(request, volume):
    from services.workers.vqgan_clip.modal_runtime import run_to_volume
    from image_mode import annotate
    result = run_to_volume(request["prompt"], request["seed"], request["deadline_at"],
                           request["run_id"], request["attempt_id"], volume)
    path = RESULTS_ROOT / request["attempt_id"] / "receipt.json"
    receipt = json.loads(path.read_text())
    if receipt.get("model_id") != "vqgan-clip":
        raise ValueError("Wrong VQGAN model")
    annotate(receipt)
    path.write_text(json.dumps(receipt))
    return result


def _image(request, volume):
    from image_mode import run_image
    return run_image(request, _source_png(), volume)


def _sd14(request: dict[str, Any], volume: Any) -> Any:
    """sd-1-4 has no run_to_volume: modal_service.py::generate inlines the
    subprocess call and the receipt envelope, so the equivalent lives here."""
    from services.workers.sd14.k8s_infer import run_to_volume
    return run_to_volume(request["prompt"], request["seed"], request["deadline_at"],
                         request["run_id"], request["attempt_id"], volume)


HANDLERS: dict[str, Callable[[dict[str, Any], Any], Any]] = {
    "sd-1-4": _sd14,
    "dalle-mega": _dalle_mini,
    "ganbreeder": _ganbreeder,
    "aligndraw": _museum,
    "attngan-coco": _museum,
    "laion400m": _laion,
    "sdxl": _sdxl,
    "controlnet": _controlnet,
    "vqgan-clip": _vqgan,
    "dalle-mini": _dalle_mini,
    "disco-diffusion": _disco,
    "dcgan": _dcgan,
    "biggan": _biggan,
    "draw": _early_neural,
    "original-vae": _early_neural,
    "deepdream": _deepdream,
    "pix2pix": _pix2pix,
    "stylegan": _stylegan,
    "efros-leung": _texture,
    "image-quilting": _texture,
}


def _sd14_resident() -> Any:
    from services.workers.sd14.k8s_infer import Resident
    return Resident()


#: Models that can hold their weights across attempts, for the warm worker in
#: warm.py. A resident session has the same run(request, volume) shape as a
#: handler and is only worth writing where loading dominates: Stable Diffusion
#: spends 39.1 s of a 58.6 s run on it, while pix2pix spends 1.7 s and DeepDream
#: 0.4 s. Anything absent here still runs through HANDLERS, reloading per
#: attempt, which is exactly what the per-attempt Job did.
RESIDENT: dict[str, Callable[[], Any]] = {
    "sd-1-4": _sd14_resident,
}


def _record_experimental(request, receipt):
    model = request["model_id"]
    runtime = request["experimental_runtime"]
    if model not in ("sdxl", "dalle-mega", "disco-diffusion", "laion400m") or runtime != model + "-local-gpu-v1":
        raise ValueError("Unknown experimental profile")
    deviations = ["Local GPU instead of the pinned L4"]
    if model in ("disco-diffusion", "laion400m"):
        versions = receipt["versions"]
        if (versions.get("torch"), versions.get("torchvision")) != ("1.11.0+cu113", "0.12.0+cu113"):
            raise ValueError("CUDA worker does not match its experimental runtime")
        deviations = [
            "Local GPU instead of the pinned T4",
            "torch and torchvision built for CUDA 11.3 (+cu113) instead of the pinned 10.2 wheels",
            "PT_GNU_STACK executable bit cleared on torch shared objects",
        ]
    receipt.update(runtime_profile_id=runtime, deviations=receipt.get("deviations", []) + deviations)


def main(argv: list[str] | None = None) -> int:
    request = json.loads(Path(REQUEST_FILE).read_text())
    model_id = request.get("model_id")
    handler = HANDLERS.get(model_id)
    if handler is None:
        print(f"No worker handler for model {model_id!r}", file=sys.stderr)
        return 2
    volume = modal_shim.StubVolume()
    if model_id in ("disco-diffusion", "laion400m"):
        if ("experimental_runtime" in request) != (os.environ.get("OLD_MODELS_EXPERIMENTAL_CUDA") == "1"):
            raise RuntimeError("Rebuild this worker for the selected CUDA profile")
    if request["parameters"].get("image_mode") == "init":
        handler = _image
    handler(request, volume)
    published = RESULTS_ROOT / request["attempt_id"]
    receipt = published / "receipt.json"
    if not receipt.is_file():
        print("Worker exited without publishing a complete result", file=sys.stderr)
        return 3
    if not (published / "image.png").is_file():
        # A refused image is a finished attempt with a reason, not a failure.
        # Exiting non-zero here made every policy block look like a broken
        # worker in the pod's status as well as in its logs.
        if json.loads(receipt.read_text()).get("error_code") != "policy_blocked":
            print("Worker exited without publishing a complete result", file=sys.stderr)
            return 3
    elif "experimental_runtime" in request:
        data = json.loads(receipt.read_text())
        _record_experimental(request, data)
        receipt.write_text(json.dumps(data))
    # The control service reads the files; stdout carries no caller data.
    print("Published result")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
