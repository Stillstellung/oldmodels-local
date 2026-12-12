"""Exact CPU token count only. Root control applies its separate prompt policy."""
from pathlib import Path
import hashlib
import subprocess
import sys
from .runtime import _validate_prompt, parse_prompt_weights, load_lock


def tokenize_prompt(prompt, stage_root='/opt/vqgan'):
    _validate_prompt(prompt)
    lock=load_lock();root=Path(stage_root)/'CLIP'
    clip_file=root/'clip/clip.py'
    if hashlib.sha256(clip_file.read_bytes()).hexdigest()!=lock['clip_code']['clip_py_sha256']:
        raise ValueError('CLIP source integrity failure')
    revision=subprocess.check_output(['git','-C',str(root),'rev-parse','HEAD'],text=True,timeout=10).strip()
    if revision!=lock['clip_code']['revision']:raise ValueError('CLIP revision mismatch')
    subprocess.run(['git','-C',str(root),'diff','--exit-code','HEAD','--'],check=True,stdout=subprocess.DEVNULL,timeout=10)
    sys.path.insert(0,str(root))
    import importlib
    module=importlib.import_module("clip.clip")
    if Path(module.__file__).resolve()!=clip_file.resolve():
        raise ValueError("Different CLIP module already imported")
    _tokenizer=module._tokenizer
    counts=[len(_tokenizer.encode(text))+2 for text,_ in parse_prompt_weights(prompt)]
    return {'tokenizer_revision':revision,'token_count_including_special':max(counts)}
