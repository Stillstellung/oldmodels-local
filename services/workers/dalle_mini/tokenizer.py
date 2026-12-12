"""Original Mini normalization/BPE, counted before any truncation."""
import hashlib
import json
from pathlib import Path
import random

from constants import MINI_REVISION as REVISION
ROOT=Path('/opt/models/dalle-mini')
NORMALIZATION_SHA256='26bc86b265dacb1f3974fc5aec5fd2523319a2a5207c6ff5c3c602a0f146574b'


def normalize_and_count(processor,prompt):
    # The author's <person> expansion uses Python random. Fix only this
    # preprocessing RNG so admission and generation see the same original text.
    previous=random.getstate()
    try:
        random.seed(0)
        normalized=processor.text_processor(prompt) if processor.normalize_text else prompt
    finally: random.setstate(previous)
    ids=processor.tokenizer(normalized,truncation=False,padding=False,add_special_tokens=True)['input_ids']
    return {'tokenizer_revision':REVISION,'normalization_sha256':NORMALIZATION_SHA256,
            'normalization_seed':0,'token_count_including_special':len(ids),
            'normalized_prompt':normalized,
            'normalized_prompt_sha256':hashlib.sha256(normalized.encode()).hexdigest()}


def validate_prompt(prompt):
    if not isinstance(prompt,str) or not prompt.strip() or len(prompt)>500: raise ValueError('Invalid prompt')
    inventory=json.loads(Path(__file__).with_name('artifact-files.json').read_text())['artifacts']
    for item in inventory:
        if not item['path'].startswith('dalle-mini/') or item['path'].endswith('flax_model.msgpack'): continue
        path=ROOT/item['path']
        if path.is_symlink() or not path.is_file() or path.stat().st_size!=item['bytes'] or hashlib.sha256(path.read_bytes()).hexdigest()!=item['sha256']:
            raise ValueError('Tokenizer integrity mismatch')
    from compat import import_dalle_mini
    _,Processor,_=import_dalle_mini()
    processor=Processor.from_pretrained(str(ROOT/'dalle-mini'/REVISION))
    return normalize_and_count(processor,prompt)
