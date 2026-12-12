"""SD 1.4 on a self-hosted GPU. Transcription of modal_smoke.py::smoke plus the
receipt envelope from modal_service.py::generate, with Modal removed.

Sampling is byte-for-byte the same operations: seed_everything, the pinned
v1-inference.yaml, the CompVis PLMSSampler at 50 steps and guidance 7.5,
eta 0.0, shape [4,64,64], the historical safety checker, autocast.

Three forced deviations, each measured on an RTX 3060 Ti and each recorded in
the receipt so a recipe never overstates what produced an image:

  1. fp16 UNet/VAE weights. fp32 exhausts an 8 GiB card at 512x512, dying in
     cross-attention with ~180 MiB free. fp16 peaks at 4.30 GiB.
  2. torch built for CUDA 11.3. The pinned PyPI wheel is CUDA 10.2 and carries
     no sm_86 kernels at all.
  3. PT_GNU_STACK cleared on torch's shared objects, because Linux >= 6.14
     refuses to load a library that requests an executable stack.

Structure mirrors the original: run_to_volume supervises a deadline-bounded
subprocess that does the tensor work, so an overrunning attempt is killed
rather than trusted to stop itself.

That subprocess can also be kept, which is what Resident does. Loading is 39 s
of a 59 s run here and the hosted design paid it per attempt only because Modal
kept a container alive for 15 s. Holding it costs the GPU while idle, so the
warm worker that owns a Resident is the thing that bounds that, not this file.
"""
from __future__ import annotations

import hashlib
import importlib.metadata
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

# Pinned identities. Asserted against modal_smoke.py by test_k8s_infer.py so the
# two cannot drift; the Node verifier rejects any receipt that disagrees.
CODE_REV = '21f890f9da3cfbeaba8e2ac3c425ee9e998d5229'
CLIP_CODE_REV = 'd05afc436d78f1c48dc0dbf8e5980a9d471f35f6'
TAMING_REV = '3ba01b241669f5ade541ce990f7650a3b8f65318'
WEIGHTS_REV = 'f0bb45b49990512c454cf2c5670b0952ef2f9c71'
WEIGHTS_SHA = 'fe4efff1e174c627256e44ec2991ba279b3816e364b49f9be2abc0b3ff3f8556'
CLIP_REV = '32bd64288804d66eefd0ccbe215aa642df71cc41'
SAFETY_REV = 'cb41f3a270d63d454d385fc2e4f571c487c253c5'

POLICY_VERSION = 'sd14-beta-v1'
SAFETY_NOTE = 'historical checker passed; not production review clearance'
DEVIATIONS = [
    'fp16 UNet/VAE weights',
    'torch built for CUDA 11.3 (+cu113) instead of the pinned 10.2 wheel',
    'PT_GNU_STACK executable bit cleared on torch shared objects',
]
#: Appended by a resident attempt, which is every attempt after the one that
#: loaded the model. The pixels are identical either way, but the checkpoint was
#: hashed once at load rather than re-read for this attempt, and the receipt has
#: to say which of the two it means.
RESIDENT_DEVIATION = ('model held resident between attempts; the checkpoint digest was '
                      'verified at load rather than re-read for this attempt')
MODELS_ROOT = Path(os.environ.get('OLD_MODELS_SD14_ROOT', '/opt/models/sd14'))
RESULTS_ROOT = Path(os.environ.get('OLD_MODELS_RESULTS_ROOT', '/results'))
#: Matches modal_service.py:128; leaves headroom inside the 300 s function limit.
MAX_INFERENCE_SECONDS = 280
ID = re.compile(r'[a-z0-9][a-z0-9._-]{0,95}')


def _load() -> dict:
    """Everything that does not depend on the request.

    Split out from the generation step so that a warm worker can do it once.
    Nothing here reads the prompt or the seed, which is what makes the split
    safe; the one visible consequence is that seed_everything now runs after the
    model is built rather than before, so both paths seed at the same point and
    produce the same image as each other.
    """
    import torch
    from omegaconf import OmegaConf
    from transformers import CLIPTokenizer, AutoFeatureExtractor
    from diffusers.pipelines.stable_diffusion.safety_checker import StableDiffusionSafetyChecker
    from ldm.util import instantiate_from_config
    from ldm.models.diffusion.plms import PLMSSampler

    started = time.monotonic()
    local_clip = str(MODELS_ROOT / 'clip-vit-large-patch14')
    local_safety = str(MODELS_ROOT / 'safety')
    checkpoint = MODELS_ROOT / 'sd-v1-4.ckpt'

    tokenizer = CLIPTokenizer.from_pretrained(local_clip, local_files_only=True)

    # Hash before the historical pickle loader runs, as the original does.
    digest = hashlib.sha256()
    with checkpoint.open('rb') as stream:
        while chunk := stream.read(8 * 1024 * 1024):
            digest.update(chunk)
    if digest.hexdigest() != WEIGHTS_SHA:
        raise RuntimeError('Checkpoint integrity failure')

    config = OmegaConf.load('/opt/stable-diffusion/configs/stable-diffusion/v1-inference.yaml')
    config.model.params.cond_stage_config.params = {'version': local_clip}
    model = instantiate_from_config(config.model)
    state = torch.load(checkpoint, map_location='cpu')
    missing, unexpected = model.load_state_dict(state['state_dict'], strict=False)
    if missing:
        raise RuntimeError(f'Missing model weights: {missing[:8]}')
    del state
    # Deviation 1: fp32 does not fit 8 GiB at 512x512.
    model.model.half()
    model.first_stage_model.half()
    model.cuda().eval()
    sampler = PLMSSampler(model)
    safety = StableDiffusionSafetyChecker.from_pretrained(local_safety, local_files_only=True)
    extractor = AutoFeatureExtractor.from_pretrained(local_safety, local_files_only=True)
    return {'tokenizer': tokenizer, 'model': model, 'sampler': sampler,
            'safety': safety, 'extractor': extractor, 'unexpected_keys': unexpected,
            'load_seconds': time.monotonic() - started}


def _generate(loaded: dict, request: dict, work: str, resident: bool = False) -> None:
    """One attempt against an already-loaded model. The tensor work, unchanged."""
    import torch
    from PIL import Image
    from pytorch_lightning import seed_everything

    prompt, seed = request['prompt'], request['seed']
    started = time.monotonic()
    token_ids = loaded['tokenizer'](prompt, truncation=False, add_special_tokens=True)['input_ids']
    if len(token_ids) > 77:
        raise ValueError('Prompt exceeds 77 tokens including special tokens')
    model, sampler = loaded['model'], loaded['sampler']

    torch.cuda.reset_peak_memory_stats()
    seed_everything(seed)
    with torch.no_grad(), torch.autocast('cuda'), model.ema_scope():
        unconditional = model.get_learned_conditioning([''])
        conditioning = model.get_learned_conditioning([prompt])
        latents, _ = sampler.sample(S=50, conditioning=conditioning, batch_size=1, shape=[4, 64, 64],
                                    verbose=False, unconditional_guidance_scale=7.5,
                                    unconditional_conditioning=unconditional, eta=0.0)
        decoded = torch.clamp((model.decode_first_stage(latents) + 1.0) / 2.0, min=0.0, max=1.0)
    pixels = decoded.float().cpu().permute(0, 2, 3, 1).numpy()
    torch.cuda.synchronize()
    generated = time.monotonic()
    peak = torch.cuda.max_memory_allocated()

    pil = [Image.fromarray((pixels[0] * 255).round().astype('uint8'))]
    with torch.no_grad():
        _, flags = loaded['safety'](images=pixels.copy(),
                                    clip_input=loaded['extractor'](pil, return_tensors='pt').pixel_values)
    if any(flags):
        Path(work, 'rejection.json').write_text(json.dumps({'error_code': 'policy_blocked'}))
        return

    buffer = io.BytesIO()
    Image.fromarray((pixels[0] * 255).astype('uint8')).save(buffer, format='PNG')
    png = buffer.getvalue()
    deviations = list(DEVIATIONS)
    if resident:
        # The image is identical either way, but the receipt should not imply
        # that this attempt re-read and re-hashed the checkpoint when it did not.
        deviations.append(RESIDENT_DEVIATION)
    receipt = {
        'measurement_kind': 'measured', 'model_id': 'sd-1-4', 'fidelity': 'reconstruction',
        'code_revision': CODE_REV, 'clip_code_revision': CLIP_CODE_REV,
        'taming_revision': TAMING_REV, 'weights_revision': WEIGHTS_REV,
        'checkpoint_sha256': WEIGHTS_SHA, 'clip_revision': CLIP_REV, 'safety_revision': SAFETY_REV,
        'seed': seed, 'prompt': prompt, 'token_count_including_special': len(token_ids),
        'parameters': {'width': 512, 'height': 512, 'steps': 50, 'guidance_scale': 7.5,
                       'sampler': 'CompVis PLMSSampler', 'image_count': 1},
        'gpu': torch.cuda.get_device_name(), 'cuda': torch.version.cuda,
        'versions': {name: importlib.metadata.version(name) for name in
                     ['torch', 'transformers', 'diffusers', 'numpy', 'pytorch-lightning']},
        'precision': 'autocast-fp16-weights',
        # What this attempt spent loading, which is zero once the model is held,
        # and how long the load that produced this model actually took.
        'load_seconds': 0.0 if resident else loaded['load_seconds'],
        'model_load_seconds': loaded['load_seconds'], 'resident': resident,
        'inference_seconds': generated - started,
        'total_function_seconds': time.monotonic() - started,
        'output_sha256': hashlib.sha256(png).hexdigest(), 'output_bytes': len(png),
        'unexpected_checkpoint_keys': loaded['unexpected_keys'],
        'peak_vram_allocated_bytes': peak,
        'deviations': deviations,
        'safety_check': SAFETY_NOTE,
        'safety_margin': 0,
        'watermark': 'omitted for private smoke',
    }
    Path(work, 'image.png').write_bytes(png)
    Path(work, 'receipt.json').write_text(json.dumps(receipt))


def infer(request_path: str, work: str) -> None:
    """The tensor work, in its own process so a deadline can end it."""
    _generate(_load(), json.loads(Path(request_path).read_text()), work)


def serve(commands=None, replies=None) -> None:
    """Resident mode: load once, then answer one attempt per line of stdin.

    Still a child process rather than something folded into the warm worker, so
    the supervisor stays responsive and can end an overrunning attempt by
    killing it, which is the only guarantee the deadline actually has.
    """
    commands = sys.stdin if commands is None else commands
    if replies is None:
        # The reply channel is a duplicate of the original stdout, and file
        # descriptor 1 is then pointed at stderr. Both tqdm's sampler bar and
        # pytorch_lightning's "Global seed set" line write to stdout, and one
        # stray line corrupts the protocol; this makes that impossible rather
        # than a thing to remember about every library in the historical stack.
        replies = os.fdopen(os.dup(1), 'w')
        os.dup2(2, 1)
    loaded, served = None, 0
    for line in commands:
        if not line.strip():
            continue
        try:
            command = json.loads(line)
            # Resident means the model was already here when this command
            # arrived, which is not the same as "not the first attempt": a warm
            # worker loads before it accepts anything, so its first attempt is
            # resident too and spent no time loading.
            arrived_loaded = loaded is not None
            if loaded is None:
                loaded = _load()
            if command.get('op') == 'infer':
                _generate(loaded, json.loads(Path(command['request']).read_text()),
                          command['work'], resident=arrived_loaded)
                served += 1
            reply = {'ok': True, 'model_load_seconds': loaded['load_seconds'], 'served': served}
        except Exception as failure:  # reported, never raised: the caller decides
            reply = {'ok': False, 'error': f'{type(failure).__name__}: {failure}'}
        replies.write(json.dumps(reply) + '\n')
        replies.flush()


def child_environment(work: str) -> dict[str, str]:
    """Curated environment for the inference child, transcribed from
    modal_service.py::sd14_environment.

    HOME and TMPDIR are redirected into the work directory because the pod runs
    as uid 65534, whose home is /nonexistent, on a read-only root filesystem:
    any library that touches HOME (the transformers cache does) fails with
    EROFS otherwise. Passing a curated set rather than inheriting also keeps the
    parent's environment out of the historical code.
    """
    inherited = {key: os.environ[key] for key in (
        'PATH', 'LD_LIBRARY_PATH', 'CUDA_VISIBLE_DEVICES', 'NVIDIA_VISIBLE_DEVICES',
        'NVIDIA_DRIVER_CAPABILITIES', 'LANG', 'HF_HOME', 'TRANSFORMERS_CACHE',
        'CUDA_CACHE_PATH', 'CUDA_CACHE_MAXSIZE', 'OLD_MODELS_SD14_ROOT',
    ) if key in os.environ}
    inherited.update({
        'HOME': work, 'TMPDIR': work, 'XDG_CACHE_HOME': work,
        # Points at the read-only cache baked into the image. Pointing it at
        # the work directory made kornia re-download a weight on every run,
        # which the hosted worker could not do at all (block_network=True).
        'TORCH_HOME': os.environ.get('OLD_MODELS_TORCH_HOME', '/opt/torch-cache'),
        'PYTHONPATH': os.pathsep.join(sys.path),
        'PYTHONDONTWRITEBYTECODE': '1',
        # Inference must not reach the network; the weights are already local.
        'HF_HUB_OFFLINE': '1', 'TRANSFORMERS_OFFLINE': '1',
    })
    return inherited


def check_request(prompt, seed, deadline_at, run_id, attempt_id) -> None:
    """The wrapper's own guard on an already-validated request. Kept as its own
    function only so the resident path cannot drift from the per-attempt one."""
    if any(not isinstance(value, str) or ID.fullmatch(value) is None for value in (run_id, attempt_id)):
        raise ValueError('Invalid run identity')
    if type(seed) is not int or not 0 <= seed <= 4294967295:
        raise ValueError('Invalid seed')
    if type(deadline_at) not in (int, float) or deadline_at <= time.time():
        raise ValueError('Invalid deadline')
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 500:
        raise ValueError('Invalid prompt')


def publish(work, deadline_at, run_id, attempt_id, volume):
    """Move one finished attempt from the work directory onto the results volume."""
    if time.time() >= deadline_at:
        raise TimeoutError('Attempt deadline passed')
    destination = RESULTS_ROOT / attempt_id
    destination.mkdir(parents=True, exist_ok=True)
    rejection = Path(work, 'rejection.json')
    if rejection.is_file():
        (destination / 'receipt.json').write_text(rejection.read_text())
        volume.commit()
        return {'attempt_id': attempt_id, 'error_code': 'policy_blocked'}
    receipt = json.loads(Path(work, 'receipt.json').read_text())
    receipt.update({'run_id': run_id, 'attempt_id': attempt_id, 'container_digest': None,
                    'modal_image_id': os.environ.get('OLD_MODELS_IMAGE_ID')
                                      or os.environ['MODAL_IMAGE_ID'],
                    'policy_version': POLICY_VERSION, 'policy_allowed': True})
    (destination / 'image.png').write_bytes(Path(work, 'image.png').read_bytes())
    (destination / 'receipt.json').write_text(json.dumps(receipt))
    volume.commit()
    return {'attempt_id': attempt_id}


def run_to_volume(prompt, seed, deadline_at, run_id, attempt_id, volume):
    """Same shape as every other worker's wrapper, so the entrypoint is uniform."""
    check_request(prompt, seed, deadline_at, run_id, attempt_id)
    with tempfile.TemporaryDirectory(prefix='sd14-') as work:
        request = Path(work, 'request.json')
        request.write_text(json.dumps({'prompt': prompt, 'seed': seed}))
        remaining = min(MAX_INFERENCE_SECONDS, deadline_at - time.time() - 2)
        if remaining <= 0:
            raise TimeoutError('Attempt deadline passed')
        subprocess.run([sys.executable, str(Path(__file__).resolve()), 'infer', str(request), work],
                       check=True, timeout=remaining, env=child_environment(work))
        return publish(work, deadline_at, run_id, attempt_id, volume)


class Resident:
    """One inference child, kept across attempts, with the model still on the GPU.

    The deadline guarantee is unchanged and is the reason this supervises a
    child rather than importing the model itself: an attempt that overruns is
    ended by killing the process, which costs the next attempt a reload rather
    than costing the run. Any failure recycles the child for the same reason,
    since a half-finished attempt leaves CUDA state nobody has reasoned about.

    Not thread-safe, and not meant to be: one GPU, one attempt at a time.
    """

    def __init__(self, executable=None, module=None):
        self._executable = executable or sys.executable
        self._module = module or str(Path(__file__).resolve())
        self._child = None
        self._root = None
        self.model_load_seconds = None
        self.attempts = 0

    # -- lifecycle -----------------------------------------------------------
    def _start(self) -> None:
        self._root = tempfile.mkdtemp(prefix='sd14-resident-')
        self._child = subprocess.Popen(
            [self._executable, self._module, 'serve'],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
            env=child_environment(self._root))

    def alive(self) -> bool:
        return self._child is not None and self._child.poll() is None

    def close(self) -> None:
        child, root = self._child, self._root
        self._child, self._root = None, None
        self.model_load_seconds = None
        if child is not None and child.poll() is None:
            child.kill()
            try:
                child.wait(timeout=30)
            except subprocess.TimeoutExpired:
                pass
        if root:
            shutil.rmtree(root, ignore_errors=True)

    # -- one exchange with the child ----------------------------------------
    def _exchange(self, command: dict, timeout: float) -> dict:
        self._child.stdin.write(json.dumps(command) + '\n')
        self._child.stdin.flush()
        # readline has no timeout, so it runs on a thread the kill can free.
        answer: dict = {}
        reader = threading.Thread(
            target=lambda: answer.setdefault('line', self._child.stdout.readline()), daemon=True)
        reader.start()
        reader.join(timeout)
        if reader.is_alive():
            self.close()
            raise TimeoutError('Inference exceeded the attempt deadline')
        line = answer.get('line')
        if not line:
            self.close()
            raise RuntimeError('Inference process exited without publishing a result')
        try:
            reply = json.loads(line)
        except ValueError:
            # Only reachable if something in the historical stack found its way
            # back onto the reply channel, so say what it wrote.
            self.close()
            raise RuntimeError(f'Unreadable reply from the inference process: {line[:200]!r}')
        if not reply.get('ok'):
            self.close()
            raise RuntimeError(reply.get('error') or 'Inference failed')
        return reply

    def load(self, timeout: float = 600.0) -> float:
        """Build the model now rather than inside the first visitor's attempt."""
        if not self.alive():
            self._start()
        reply = self._exchange({'op': 'load'}, timeout)
        self.model_load_seconds = reply.get('model_load_seconds')
        return self.model_load_seconds

    # -- one attempt ---------------------------------------------------------
    def run(self, request: dict, volume) -> dict:
        prompt, seed = request['prompt'], request['seed']
        deadline_at, run_id = request['deadline_at'], request['run_id']
        attempt_id = request['attempt_id']
        check_request(prompt, seed, deadline_at, run_id, attempt_id)
        if not self.alive():
            self._start()
        work = Path(self._root, attempt_id)
        work.mkdir(parents=True, exist_ok=True)
        try:
            (work / 'request.json').write_text(json.dumps({'prompt': prompt, 'seed': seed}))
            remaining = min(MAX_INFERENCE_SECONDS, deadline_at - time.time() - 2)
            if remaining <= 0:
                raise TimeoutError('Attempt deadline passed')
            reply = self._exchange({'op': 'infer', 'request': str(work / 'request.json'),
                                    'work': str(work)}, remaining)
            self.model_load_seconds = reply.get('model_load_seconds')
            self.attempts = reply.get('served', self.attempts + 1)
            return publish(work, deadline_at, run_id, attempt_id, volume)
        finally:
            # The prompt must not outlive its attempt in a process that serves
            # many of them, which a per-attempt Job got for free.
            shutil.rmtree(work, ignore_errors=True)


if __name__ == '__main__':
    if len(sys.argv) == 4 and sys.argv[1] == 'infer':
        infer(sys.argv[2], sys.argv[3])
    elif len(sys.argv) == 2 and sys.argv[1] == 'serve':
        serve()
    else:
        raise SystemExit('Usage: k8s_infer.py infer <request.json> <work-dir> | serve')
