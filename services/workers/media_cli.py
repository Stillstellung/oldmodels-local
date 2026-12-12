"""Single-attempt offline media worker. Only the validated result reaches stdout."""
import argparse
from contextlib import ExitStack, contextmanager
import hashlib
import importlib.metadata
import json
import math
import os
from pathlib import Path
import platform
import resource
import shutil
import signal
import sys
import tarfile
import tempfile
import time

from services.workers.media_controls import PROFILES, validate

WORKERS = Path(__file__).resolve().parent
CONFIG = WORKERS.parents[1] / "config"
DEVICES = {
    "vits": ("cpu",),
    "riffusion": ("cuda", "mps", "cpu"),
    "musicgen": ("cuda", "mps", "cpu"),
    "audioldm": ("cuda", "cpu"),
    "text2video-zero": ("cuda", "mps"),
    "modelscope": ("cuda", "mps", "cpu"),
    "cogvideo": ("cuda",),
}


def verify(path, pin):
    size = pin.get("size", pin.get("bytes"))
    if not path.is_file() or (size is not None and path.stat().st_size != size):
        raise ValueError("Missing or incomplete media file")
    digest = hashlib.sha256()
    with path.open("rb") as source:
        while block := source.read(4 * 1024 * 1024):
            digest.update(block)
    if digest.hexdigest() != pin["sha256"]:
        raise ValueError("Media file digest mismatch")


def stage_files(root, entries, scratch):
    """Expose just the pinned inputs to from_pretrained and legacy loaders."""
    for entry in entries:
        relative = Path(entry["path"])
        if relative.is_absolute() or ".." in relative.parts:
            raise ValueError("Invalid artifact path")
        path = (root / relative).resolve()
        if not path.is_relative_to(root.resolve()):
            raise ValueError("Invalid artifact location")
        verify(path, entry)
        target = scratch / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.symlink_to(path)


def adapt_musicgen(work, device):
    """Apply a narrow, recorded CPU/MPS port to the temporary, verified source."""
    if device == "cuda":
        return {}
    source = work / "musicgen/source/audiocraft"
    # AudioCraft imports xFormers even when its PyTorch attention path is
    # active. The packed Q,K,V unbind is the only xFormers op still reached.
    edits = {"modules/transformer.py": [
        ("from xformers import ops", "# Native port uses torch.unbind"),
        # PyTorch only tests this mask for presence to obtain is_causal.
        ("from xformers.ops import LowerTriangularMask", "# PyTorch causal marker"),
        ("return LowerTriangularMask()", "return True"),
        ("q, k, v = ops.unbind(packed, dim=2)", "q, k, v = torch.unbind(packed, dim=2)"),
        ("if memory_efficient:\n            _verify_xformers_memory_efficient_compat()",
         "if memory_efficient and _efficient_attention_backend == 'xformers':\n            _verify_xformers_memory_efficient_compat()"),
    ]}
    if device == "mps":
        edits.update({
            "models/loaders.py": [
                ("if cfg.device == 'cpu':\n        cfg.dtype = 'float32'",
                 "if cfg.device in ('cpu', 'mps'):\n        cfg.dtype = 'float32'")],
            # The pinned EnCodec decoder uses weight_norm, unsupported on
            # MPS in torch 2.1. Keep it on CPU and transfer just its tokens.
            "models/musicgen.py": [
                ("compression_model = load_compression_model(name, device=device)",
                 "compression_model = load_compression_model(name, device='cpu')")],
            "models/genmodel.py": [
                ("if self.device.type == 'cpu':", "if self.device.type in ('cpu', 'mps'):"),
                ("self.compression_model.decode(gen_tokens, None)",
                 "self.compression_model.decode(gen_tokens.cpu(), None)")],
            "modules/conditioners.py": [
                ("if autocast_dtype is None or self.device == 'cpu':",
                 "if autocast_dtype is None or self.device in ('cpu', 'mps'):")],
        })
    digests = {}
    for name, changes in edits.items():
        path = source / name
        text = path.read_text()
        for old, new in changes:
            if old not in text:
                raise RuntimeError("Unexpected AudioCraft source revision")
            text = text.replace(old, new)
        path.write_text(text)
        digests[name] = hashlib.sha256(path.read_bytes()).hexdigest()
    return digests


def speech_root():
    """Use the independently compiled, pinned VITS copy when installed."""
    native = Path(sys.prefix) / "share/oldmodels/audio"
    if (native / "vendor/vits").is_dir():
        if (native / "artifact-lock.json").read_bytes() != (WORKERS / "audio/artifact-lock.json").read_bytes():
            raise ValueError("VITS source lock changed")
        return native
    return WORKERS / "audio"


def speech_engine():
    # Phonemizer 2.2.1 on the historical worker shells out to eSpeak. The
    # native port loads the packaged eSpeak NG library without a system install.
    version = importlib.metadata.version("phonemizer")
    if version == "2.2.1":
        if not (shutil.which("espeak") or shutil.which("espeak-ng")):
            raise RuntimeError("Missing eSpeak executable")
        return "espeak"
    if version != "3.3.0":
        raise RuntimeError("Unsupported phonemizer version")
    import espeakng_loader
    from phonemizer.backend.espeak.wrapper import EspeakWrapper
    os.environ["ESPEAK_DATA_PATH"] = espeakng_loader.get_data_path()
    EspeakWrapper.set_library(espeakng_loader.get_library_path())
    return "espeak-ng " + ".".join(str(n) for n in EspeakWrapper().version)


def prepare(model, root, work):
    if model in ("vits", "riffusion"):
        source = speech_root() if model == "vits" else WORKERS / "audio"
        lock = json.loads((source / "artifact-lock.json").read_bytes())
        for pin in lock["source_files"]:
            if pin["path"].startswith("vendor/" + model + "/"):
                verify(source / pin["path"], pin)
        entries = ([dict(lock[model]["weights"], path="pretrained_ljs.pth")]
                   if model == "vits" else lock[model]["files"])
        stage_files(root / model, entries, work / model)
    elif model in ("musicgen", "audioldm"):
        lockfile = CONFIG / "audio-extra-artifact-lock.json"
        (work / "extra-artifact-lock.json").symlink_to(lockfile)
        dependency = "t5-base" if model == "musicgen" else "roberta-base"
        files = json.loads(lockfile.read_bytes())["files"]
        stage_files(root / "extra", [f for f in files if f["path"].split("/")[0] in
                    (model, dependency)], work)
        with tarfile.open(work / model / "source.tar.gz") as source:
            for item in source:
                if not item.isfile():
                    continue
                parts = Path(item.name).parts[1:]
                if not parts or ".." in parts or Path(item.name).is_absolute():
                    raise ValueError("Invalid source file")
                target = work / model / "source" / Path(*parts)
                target.parent.mkdir(parents=True, exist_ok=True)
                with source.extractfile(item) as f, target.open("xb") as dest:
                    shutil.copyfileobj(f, dest)
        dependencies = sorted(d.metadata["Name"] + "==" + d.version for d in importlib.metadata.distributions())
        (work / "python-packages.txt").write_text("\n".join(dependencies) + "\n")
    elif model in ("text2video-zero", "modelscope"):
        scope = model == "modelscope"
        lockfile = CONFIG / ("video-modelscope-lock.json" if scope else "video-artifact-lock.json")
        (work / "artifact-lock.json").symlink_to(lockfile)
        stage_files(root / model, json.loads(lockfile.read_bytes())["base"]["files"],
                    work / ("checkpoint" if scope else "base"))
    elif model == "cogvideo":
        lock = json.loads((CONFIG / "video-cogvideo-lock.json").read_bytes())
        entries = list(lock["preserved_files"])
        entries.append({"path": "accession.json", "sha256": lock["accession_sha256"]})
        stage_files(root / model, entries, work / "archive")
    else:
        raise ValueError("Unknown model")


def check_model(model, device, root):
    """Check device, immutable files and real imports without running inference."""
    if os.environ.get("OLD_MODELS_MEDIA_MODEL", model) != model:
        raise ValueError("Wrong worker")
    device = device or DEVICES[model][0]
    if device not in DEVICES[model]:
        raise ValueError("Unsupported device")
    offline()
    with tempfile.TemporaryDirectory() as directory:
        work = Path(directory)
        prepare(model, root, work)
        if (PROFILES[model]["medium"] == "video"
                and not all(shutil.which(program) for program in ("ffmpeg", "ffprobe"))):
            raise RuntimeError("Missing media encoder")
        if model == "cogvideo":
            import subprocess
            import PIL
            import numpy
            subprocess.run(["/opt/cogvideo-venv/bin/python", "-c",
                "import torch, localAttention, SwissArmyTransformer, icetk;"
                "assert torch.cuda.is_available() and torch.cuda.get_device_capability() == (8,0)"],
                check=True, timeout=45)
        else:
            import torch
            if device == "cuda" and not torch.cuda.is_available():
                raise RuntimeError("CUDA unavailable")
            if device == "mps" and not torch.backends.mps.is_available():
                raise RuntimeError("MPS unavailable")
            if model == "vits":
                speech_engine()
                sys.path.insert(0, str(speech_root() / "vendor/vits"))
                from models import SynthesizerTrn
                from text import text_to_sequence
                from scipy.io import wavfile
            elif model == "riffusion":
                sys.path.insert(0, str(WORKERS / "audio/vendor/riffusion"))
                from diffusers import StableDiffusionPipeline
                from riffusion.audio import wav_bytes_from_spectrogram_image
            elif model == "text2video-zero":
                from diffusers import TextToVideoZeroPipeline, DDIMScheduler
            elif model == "modelscope":
                from diffusers import TextToVideoSDPipeline, DPMSolverMultistepScheduler
            elif model == "audioldm":
                sys.path.insert(0, str(work / model / "source"))
                from audioldm import LatentDiffusion, text_to_audio
                from audioldm.utils import default_audioldm_config
            elif model == "musicgen":
                adapt_musicgen(work, device)
                sys.path.insert(0, str(work / model / "source"))
                from audiocraft.models import MusicGen
                if device != "cuda":
                    from audiocraft.modules.transformer import set_efficient_attention_backend
    return {"ok": True, "device": device, "model": model, "runtime_profile": "local-port"}


def offline():
    os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", TRANSFORMERS_OFFLINE="1",
                      HF_DATASETS_OFFLINE="1", TOKENIZERS_PARALLELISM="false", PYTORCH_ENABLE_MPS_FALLBACK="0")


@contextmanager
def sample_mps(torch):
    """Driver allocations and process RSS overlap on Apple Silicon. Never sum them."""
    from threading import Event, Thread
    stop = Event()
    usage = {"mps_sampled_peak_bytes": torch.mps.driver_allocated_memory()}

    def collect():
        while not stop.wait(0.1):
            usage["mps_sampled_peak_bytes"] = max(usage["mps_sampled_peak_bytes"],
                                                  torch.mps.driver_allocated_memory())
    sampler = Thread(target=collect, daemon=True)
    sampler.start()
    try:
        yield usage
    finally:
        stop.set()
        sampler.join(timeout=1)


def run(request, device, root, deadline):
    model = request.get("model") if isinstance(request, dict) else None
    if model not in DEVICES or os.environ.get("OLD_MODELS_MEDIA_MODEL", model) != model:
        raise ValueError("Wrong model")
    request = validate(request, PROFILES[model]["medium"])
    device = device or DEVICES[model][0]
    if device not in DEVICES[model]:
        raise ValueError("Unsupported device")
    if not math.isfinite(deadline) or not time.time() < deadline <= time.time() + 3600:
        raise ValueError("Expired or excessive deadline")
    offline()
    start = time.monotonic()
    with tempfile.TemporaryDirectory() as directory, ExitStack() as stack:
        work = Path(directory)
        prepare(model, root, work)
        verified = time.monotonic()
        if time.time() >= deadline:
            raise TimeoutError("Expired while validating assets")
        accelerator = platform.machine()
        if model == "cogvideo":
            # Its historical dependencies and CUDA extensions run in a separate venv.
            from services.workers.video.cogvideo import runtime
            result = runtime.generate(request, min(deadline, time.time() + 600), archive=work / "archive")
            accelerator = result["receipt"]["environment"]["accelerator"]
        else:
            import torch
            if device == "cuda":
                if not torch.cuda.is_available():
                    raise ValueError("CUDA unavailable")
                accelerator = torch.cuda.get_device_name()
            if device == "mps":
                if not torch.backends.mps.is_available():
                    raise ValueError("MPS unavailable")
                accelerator = "Apple Metal (" + platform.machine() + ")"
                # The original Riffusion wheel predates Metal memory telemetry.
                driver = (stack.enter_context(sample_mps(torch))
                          if hasattr(getattr(torch, "mps", None), "driver_allocated_memory") else {})
            if model in ("vits", "riffusion"):
                from services.workers.audio import runtime
                runtime.ROOT = WORKERS / "audio"
                if model == "vits":
                    runtime.ROOT = speech_root()
                    engine = speech_engine()
                    result = runtime.vits(request, weights=work / model / "pretrained_ljs.pth")
                    result["receipt"]["espeak"] = engine
                else:
                    result = runtime.riffusion(request, weights=work / model, device=device)
            elif model in ("audioldm", "musicgen"):
                from services.workers.audio import extra_runtime as runtime
                runtime.ROOT = work
                edits = adapt_musicgen(work, device) if model == "musicgen" else {}
                # AudioCraft and AudioLDM resolve text encoders relative to cwd.
                previous = Path.cwd()
                try:
                    os.chdir(work)
                    result = (runtime.musicgen(request, device=device) if model == "musicgen"
                              else runtime.audioldm(request, device=device))
                finally:
                    os.chdir(previous)
            elif model == "modelscope":
                from services.workers.video.modelscope import runtime
                result = runtime.generate(request, deadline, root=work, device=device)
            else:
                from services.workers.video import runtime
                result = runtime.generate(request, deadline, root=work, device=device)
            if device == "cuda":
                result["receipt"]["peak_cuda_allocated_bytes"] = torch.cuda.max_memory_allocated()
                result["receipt"]["peak_cuda_reserved_bytes"] = torch.cuda.max_memory_reserved()
            if device == "mps" and driver:
                result["receipt"]["mps_driver_allocated_bytes"] = torch.mps.driver_allocated_memory()
        if time.time() >= deadline:
            raise TimeoutError("Late media result")
        receipt = result["receipt"]
        receipt.pop("modal_image_id", None)
        receipt.update(runtime_profile="local-port", device=device, accelerator=accelerator,
                       python=platform.python_version(), asset_check_seconds=round(verified-start, 3),
                       wall_seconds=round(time.monotonic()-start, 3),
                       runtime_sha256=hashlib.sha256(Path(runtime.__file__).read_bytes()).hexdigest())
        receipt["runtime"] = {"python": receipt["python"], "accelerator": accelerator,
                              "torch": receipt.get("torch", receipt.get("torch_version", receipt.get("environment", {}).get("torch"))),
                              "source_sha256": receipt["runtime_sha256"]}
        peak_rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        receipt["runtime"].update(peak_process_rss_bytes=peak_rss * (1 if sys.platform == "darwin" else 1024),
                                  wall_seconds=receipt["wall_seconds"])
        if device == "mps":
            receipt["runtime"].update(driver)
        for key in ("dependency_lock_sha256", "generator_device", "decoder_device", "inference_dtype", "peak_cuda_allocated_bytes"):
            if key in receipt:
                receipt["runtime"][key] = receipt[key]
        receipt["deviations"] = ["Local interpreter and verified offline model files"]
        if model == "vits":
            receipt["runtime"].update(phonemizer=receipt["phonemizer_version"], espeak=receipt["espeak"])
            if receipt["phonemizer_version"] != "2.2.1":
                receipt["deviations"].append("Native phonemizer and eSpeak NG can change pronunciation")
        if model == "riffusion" and device != "cuda":
            receipt["deviations"].append("Float32 diffusion with a CPU seed generator and CPU inverse mel / Griffin–Lim decoder")
        if model == "musicgen" and edits:
            receipt["runtime"]["adapted_sha256"] = edits
            receipt["deviations"].append("PyTorch attention and torch.unbind replace xFormers imports")
            if device == "mps":
                receipt["runtime"]["decoder_device"] = "cpu"
                receipt["deviations"].append("MPS float32 without autocast and CPU EnCodec decoder")
        if device != DEVICES[model][0]:
            receipt["deviations"].append("Requested " + device + " instead of " + DEVICES[model][0])
        return result


def interrupt(*_):
    # BaseException also triggers the CogVideo adapter's child process cleanup.
    raise SystemExit(124)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", choices=tuple(DEVICES), help="Verify a model without inference")
    parser.add_argument("--deadline", type=float)
    parser.add_argument("--device", choices=("cpu", "mps", "cuda"))
    args = parser.parse_args()
    deadline = args.deadline if args.deadline is not None else time.time() + 600
    root = Path(os.environ.get("OLD_MODELS_MEDIA_ROOT", "/models/media")).resolve()
    # Keep legacy dependencies from writing diagnostics or input text to either
    # the JSON result channel or process logs, including native extension output.
    with os.fdopen(os.dup(1), "w") as output, os.fdopen(os.dup(2), "w") as errors, open(os.devnull, "w") as sink:
        os.dup2(sink.fileno(), 1)
        os.dup2(sink.fileno(), 2)
        signal.signal(signal.SIGTERM, interrupt)
        signal.signal(signal.SIGALRM, interrupt)
        try:
            signal.alarm(max(1, min(3600, math.ceil(deadline - time.time()))))
            if args.check:
                result = check_model(args.check, args.device, root)
            else:
                body = sys.stdin.buffer.read(4097)
                if len(body) > 4096:
                    raise ValueError("Request too large")
                result = run(json.loads(body), args.device, root, deadline)
            output.write(json.dumps(result, allow_nan=False, separators=(",", ":")) + "\n")
        except Exception as error:
            errors.write(f"Media worker failed ({type(error).__name__}).\n")
            return 1
        finally:
            signal.alarm(0)
    return 0


if __name__ == "__main__":
    sys.exit(main())
