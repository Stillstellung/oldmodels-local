"""Maintainer-only: regenerate exact source inventory after reviewing code changes."""
import hashlib
import json
from pathlib import Path
ROOT = Path(__file__).resolve().parent
excluded = {'code-lock.json','cpu_probe.py','modal_runtime.py','build_image.py','gpu_smoke.py','refresh_code_lock.py'}
entries=[]
for path in sorted(ROOT.rglob('*')):
    if path.is_file() and path.name not in excluded and not {'__pycache__','tests','evidence'}.intersection(path.relative_to(ROOT).parts):
        raw=path.read_bytes(); entries.append({'path':str(path.relative_to(ROOT)),'bytes':len(raw),'sha256':hashlib.sha256(raw).hexdigest()})
(ROOT/'code-lock.json').write_text(json.dumps({'files':entries},indent=2)+'\n')
print(hashlib.sha256((ROOT/'code-lock.json').read_bytes()).hexdigest())
