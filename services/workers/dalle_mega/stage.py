"""Build-only large-file transfer; immutable revisions, followed by full hash verification."""
import json
from pathlib import Path
from huggingface_hub import hf_hub_download
from public_stage import verify

root = Path('/opt/models/dalle-mini')
entries = json.loads(Path('/opt/mini-worker/artifact-files.json').read_text())['artifacts']
for entry in entries:
    path = root / entry['path']
    if path.exists():
        continue
    # Only the pinned manifest determines repository, revision and destination.
    repository, suffix = entry['url'].removeprefix('https://huggingface.co/').split('/resolve/')
    revision, filename = suffix.split('/', 1)
    print('Staging original public asset:', repository, filename, entry['bytes'], flush=True)
    downloaded = hf_hub_download(repo_id=repository, revision=revision, filename=filename, local_dir=str(path.parent))
    if Path(downloaded) != path:
        raise ValueError('Unexpected artifact destination')
verify(root)
print('Mega and decoder inventory fully SHA-256 verified', flush=True)
