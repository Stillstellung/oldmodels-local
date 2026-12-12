"""Inference with preserved publisher sources. No training or voice cloning."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import time
import wave

from services.workers.audio.controls import validate

ROOT = Path('/opt/audio')
_vits = None
_riffusion = None
_riffusion_key = None


def package(request, wav, sample_rate, started, **extra):
    with wave.open(io.BytesIO(wav)) as audio:
        duration = audio.getnframes() / audio.getframerate()
        if audio.getnchannels() != 1 or audio.getsampwidth() != 2 or audio.getframerate() != sample_rate or not 0 < duration <= 30:
            raise ValueError('Invalid audio output')
    lock = json.loads((ROOT / 'artifact-lock.json').read_text())
    receipt = dict(version=1, model=request['model'], parameters=request, sample_rate=sample_rate,
                   channels=1, encoding='PCM16 WAV', duration_seconds=duration, bytes=len(wav),
                   sha256=hashlib.sha256(wav).hexdigest(), function_seconds=round(time.monotonic()-started, 3),
                   source_revision=lock[request['model']]['revision'], modal_image_id=os.environ.get('MODAL_IMAGE_ID'),
                   artifact_lock_sha256=hashlib.sha256((ROOT / 'artifact-lock.json').read_bytes()).hexdigest(), **extra)
    # torch.__version__ is a TorchVersion str subclass. Never send its Python
    # class over Modal's pickle transport to a gateway without PyTorch installed.
    receipt = json.loads(json.dumps(receipt, allow_nan=False))
    return {'wav': base64.b64encode(wav).decode(), 'receipt': receipt}


def vits(request, *, weights='/models/pretrained_ljs.pth'):
    global _vits
    validate(request)
    started = time.monotonic()
    import numpy as np
    import torch
    from scipy.io import wavfile
    torch.set_num_threads(2)
    sys.path.insert(0, str(ROOT / 'vendor/vits'))
    import commons
    from models import SynthesizerTrn
    from text import text_to_sequence
    from text.symbols import symbols
    config = json.loads((ROOT / 'vendor/vits/configs/ljs_base.json').read_text())
    if _vits is None:
        model = SynthesizerTrn(len(symbols), config['data']['filter_length']//2+1,
                              config['train']['segment_size']//config['data']['hop_length'], **config['model']).eval()
        checkpoint = torch.load(weights, map_location='cpu', weights_only=True)
        model.load_state_dict(checkpoint['model'], strict=True)
        _vits = model
    torch.manual_seed(request['seed'])
    tokens = text_to_sequence(request['text'], config['data']['text_cleaners'])
    if not tokens or len(tokens) > 600:
        raise ValueError('Text could not be converted to a short English utterance')
    tokens = commons.intersperse(tokens, 0)
    x = torch.LongTensor(tokens).unsqueeze(0)
    with torch.inference_mode():
        output, _, mask, _ = _vits.infer(x, torch.LongTensor([len(tokens)]),
            noise_scale=request['variation'], noise_scale_w=request['timing'], length_scale=1/request['speed'], max_len=2584)
    if mask.shape[-1] > 2583:
        raise ValueError('Speech exceeds 30 seconds. Use a shorter sentence or a faster speed.')
    samples = output[0, 0].float().numpy()
    if not np.isfinite(samples).all() or np.max(np.abs(samples)) < 1e-5:
        raise ValueError('Speech output was empty or invalid')
    wav = io.BytesIO()
    wavfile.write(wav, 22050, (np.clip(samples, -1, 1)*32767).astype(np.int16))
    import phonemizer
    return package(request, wav.getvalue(), 22050, started, voice='LJ Speech — original author checkpoint',
                   torch_version=torch.__version__, phonemizer_version=phonemizer.__version__)


def _riffusion_decoder(audio, device):
    # The pinned wrapper omits the lower-level converter's device argument.
    # Bind it per call without rewriting the source or mutating module globals.
    from functools import partial
    from types import FunctionType
    decode = audio.wav_bytes_from_spectrogram_image
    if device == 'cuda':
        return decode
    namespace = dict(decode.__globals__, waveform_from_spectrogram=partial(
        audio.waveform_from_spectrogram, device='cpu'))
    return FunctionType(decode.__code__, namespace, decode.__name__, decode.__defaults__, decode.__closure__)


def riffusion(request, *, weights='/models/riffusion', device='cuda'):
    global _riffusion, _riffusion_key
    validate(request)
    if device not in ('cuda', 'cpu', 'mps'):
        raise ValueError('Unsupported device')
    started = time.monotonic()
    import numpy as np
    import torch
    from diffusers import StableDiffusionPipeline
    generator_device = 'cuda' if device == 'cuda' else 'cpu'
    dtype = torch.float16 if device == 'cuda' else torch.float32
    key = (str(weights), device)
    if _riffusion is None or _riffusion_key != key:
        pipeline = StableDiffusionPipeline.from_pretrained(weights, torch_dtype=dtype,
            safety_checker=None, feature_extractor=None, requires_safety_checker=False, local_files_only=True).to(device)
        if device == 'mps':
            pipeline.enable_attention_slicing()
        pipeline.set_progress_bar_config(disable=True)
        _riffusion, _riffusion_key = pipeline, key
    if len(_riffusion.tokenizer(request['text'], truncation=False)['input_ids']) > 77:
        raise ValueError('Prompt is too long for the original text encoder. Shorten it.')
    image = _riffusion(request['text'], height=512, width=512, num_inference_steps=request['steps'],
        guidance_scale=request['guidance'], generator=torch.Generator(generator_device).manual_seed(request['seed'])).images[0]
    # The original December 2022 converter uses iterative inverse mel scaling and Griffin–Lim.
    # Its fixed parameters and PCM conversion are retained verbatim in vendor/riffusion/riffusion/audio.py.
    sys.path.insert(0, str(ROOT / 'vendor/riffusion'))
    from riffusion import audio as riffusion_audio
    torch.manual_seed(request['seed'])
    if device == 'cuda':
        torch.cuda.manual_seed_all(request['seed'])
    wav, _ = _riffusion_decoder(riffusion_audio, device)(image)
    png = io.BytesIO(); image.save(png, format='PNG')
    result = package(request, wav.getvalue(), 44100, started, decoder='riffusion-hobby-v0.2.0',
        device=device, generator_device=generator_device, decoder_device=generator_device,
        inference_dtype='float16' if device == 'cuda' else 'float32',
        torch_version=torch.__version__, spectrogram_sha256=hashlib.sha256(png.getvalue()).hexdigest())
    # Reject silence, malformed or numerically saturated reconstructions instead of presenting success.
    with wave.open(io.BytesIO(wav.getvalue())) as audio:
        samples = np.frombuffer(audio.readframes(audio.getnframes()), dtype='<i2')
    if np.max(np.abs(samples.astype(np.int32))) < 10:
        raise ValueError('This seed produced silence. Try a different prompt or seed.')
    result['spectrogram'] = base64.b64encode(png.getvalue()).decode()
    return result
