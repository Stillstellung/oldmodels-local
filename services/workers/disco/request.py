"""Cheap strict request validation; pinned BPE import does not import Torch."""
import importlib.util
import math
from pathlib import Path
import re
import time

MODEL_ID = 'disco-diffusion'
PRESET_ID = 'disco-v5.4.0-serving-cheap-t4'
POLICY_VERSION = 'disco-beta-v1'
PARAMETERS = {'model_id': MODEL_ID, 'width': 512, 'height': 384, 'image_count': 1,
              'steps': 50, 'skip_steps': 10, 'cutn_batches': 1, 'eta': 0.8,
              'clip_guidance_scale': 5000, 'use_secondary_model': True}
FIELDS = {'prompt', 'seed', 'deadline_at', 'run_id', 'attempt_id'}
_TOKENIZER = None


def validate_prompt(prompt):
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 500:
        raise ValueError('Prompt must contain 1–500 characters')
    if re.search(r'https?://', prompt, re.I) or '\x00' in prompt:
        raise ValueError('Prompt URLs or NULs are not supported')
    if re.search(r'\b(nude|naked|porn|pornographic|sex|sexual|nsfw|gore|beheading|dismembered)\b', prompt, re.I):
        raise ValueError('Prompt rejected by narrow beta policy')
    parts = [p.strip() for p in prompt.split('|')]
    texts, weights = [], []
    for part in parts:
        pieces = part.rsplit(':', 1)
        weight = float(pieces[1]) if len(pieces) == 2 else 1.0
        if not pieces[0].strip() or not math.isfinite(weight) or abs(weight) > 100:
            raise ValueError('Prompt segments need text and finite weights within [-100,100]')
        texts.append(pieces[0]); weights.append(weight)
    if not math.isfinite(sum(weights)) or abs(sum(weights)) < .001:
        raise ValueError('Prompt weights must have a nonzero finite sum')
    global _TOKENIZER
    if _TOKENIZER is None:
        from integrity import verify_code
        verify_code()
        path = Path(__file__).resolve().parent / 'vendor/CLIP/clip/simple_tokenizer.py'
        spec = importlib.util.spec_from_file_location('disco_bpe', path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        _TOKENIZER = module.SimpleTokenizer()
    lengths = [len(_TOKENIZER.encode(t)) + 2 for t in texts]
    if max(lengths) > 77:
        raise ValueError('Prompt exceeds 77 CLIP tokens including special tokens; no silent truncation')
    return {'token_count': max(lengths), 'segment_token_counts': lengths, 'policy_allowed': True,
            'policy_version': POLICY_VERSION, 'tokenizer_revision': 'b46f5ac7587d2e1862f8b7b1573179d80dcdd620'}


def validate_request(request, *, now=None):
    if not isinstance(request, dict) or set(request) != FIELDS:
        raise ValueError('Unexpected or missing request fields')
    for field in ('run_id', 'attempt_id'):
        if not isinstance(request[field], str) or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,95}', request[field]):
            raise ValueError('Invalid ' + field)
    if type(request['seed']) is not int or not 0 <= request['seed'] <= 2**32 - 1:
        raise ValueError('Seed must be uint32')
    deadline = request['deadline_at']; now = time.time() if now is None else now
    if type(deadline) not in (float, int) or not math.isfinite(deadline) or not 0 < deadline - now <= 300:
        raise ValueError('Deadline must be future and within 300 seconds')
    return validate_prompt(request['prompt'])
