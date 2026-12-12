"""Pinned source installation with small, recorded compatibility edits only."""
import hashlib
import json
from pathlib import Path
import tarfile
import urllib.request


def retrieve(item, target):
    with urllib.request.urlopen(item['url'], timeout=60) as response:
        data = response.read(item['size'] + 1)
    if len(data) != item['size'] or hashlib.sha256(data).hexdigest() != item['sha256']:
        raise ValueError('Pinned source checksum mismatch')
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)


def stage_source():
    root = Path('/opt/cogvideo')
    lock = json.loads((root / 'artifact-lock.json').read_text())
    for item in lock['source']['files']:
        item = dict(item, url=f"https://raw.githubusercontent.com/{lock['source']['repo']}/{lock['source']['revision']}/{item['path']}")
        retrieve(item, root / 'original' / item['path'])
    import shutil
    shutil.copytree(root / 'original', root / 'source', dirs_exist_ok=True)
    source = root / 'source/cogvideo_pipeline.py'
    text = source.read_text()
    replacements = [
        ('raw_text = promptlist[now_qi]', 'if now_qi >= len(promptlist):\n                    break\n                raw_text = promptlist[now_qi]'),
        ('f"{now_qi}_{raw_text}"', 'f"{now_qi}_cogvideo"'),
        ('max_bz=12, onCUDA=False', 'max_bz=4, onCUDA=False'),
    ]
    for old, new in replacements:
        if text.count(old) != 1:
            raise ValueError('Pinned source compatibility context changed')
        text = text.replace(old, new)
    # Preserve every final decoded frame losslessly, using the author's normalize=True.
    text = text.replace('.jpg', '.png')
    lines = []
    for line in text.splitlines():
        if line.lstrip().startswith('os.system(f"gifmaker'):
            line = line[:len(line)-len(line.lstrip())] + 'pass  # Old Models: encode MP4 from saved PNGs in the bounded adapter.'
        lines.append(line)
    text = '# Old Models compatibility edits: bounded batch, EOF, opaque paths, PNG and external MP4 encoding.\n' + '\n'.join(lines) + '\n'
    source.write_text(text)
    patches = {'original_sha256': next(i['sha256'] for i in lock['source']['files'] if i['path']=='cogvideo_pipeline.py'),
               'adapted_sha256': hashlib.sha256(source.read_bytes()).hexdigest(),
               'changes': ['Exit after the finite input file', 'Use opaque output directories', 'DSR batch size 4',
                           'Save PNG instead of JPEG with original frame normalization', 'Omit GIF subprocess; adapter writes H.264 MP4']}
    (root/'compatibility.json').write_text(json.dumps(patches, indent=2)+'\n')
    for item in lock['dependencies']['source_packages']:
        retrieve(item, root/'packages'/f"{item['name']}-{item['version']}.tar.gz")
    attention = lock['dependencies']['local_attention']
    archive = root/'packages/local-attention.tar.gz'
    retrieve(attention, archive)
    with tarfile.open(archive) as tar:
        for member in tar.getmembers():
            if not member.isfile():
                continue
            parts = Path(member.name).parts[1:]
            if not parts or '..' in parts or Path(member.name).is_absolute():
                raise ValueError('Unsafe source archive')
            target = root/'local-attention'/Path(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(tar.extractfile(member).read())

    setup = root/'local-attention/setup.py'
    original = setup.read_text()
    assertion = "assert cuda.is_available(), 'Please install CUDA for GPU support.'"
    if original.count(assertion) != 1:
        raise ValueError('Pinned CUDA build guard changed')
    # Compile against the installed CUDA toolkit with an explicit A100 target;
    # the build machine need not itself hold a paid GPU.
    adapted = original.replace(assertion, "assert __import__('os').path.isfile('/usr/local/cuda/bin/nvcc'), 'CUDA compiler is required'")
    setup.write_text('# Old Models: allow GPU-free CUDA cross-compilation for sm80.\n'+adapted)
    patches['local_attention_setup_original_sha256'] = hashlib.sha256(original.encode()).hexdigest()
    patches['local_attention_setup_adapted_sha256'] = hashlib.sha256(setup.read_bytes()).hexdigest()
    patches['changes'].append('Compile the original attention kernel for A100 on a CPU builder with CUDA nvcc')
    (root/'compatibility.json').write_text(json.dumps(patches,indent=2)+'\n')
