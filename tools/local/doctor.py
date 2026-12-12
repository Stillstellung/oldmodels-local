"""Read-only, model-specific checks for the local launcher."""
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

from assets import IMAGES, NATIVE_MEDIA, ROOT, download_plan, format_size, storage_for
from native import binary


def probe(*args, input_text=None):
    try:
        return subprocess.check_output(args, text=True, input=input_text, stderr=subprocess.DEVNULL, timeout=8).strip()
    except (OSError, subprocess.SubprocessError, UnicodeError):
        return ''


def memory_bytes():
    if sys.platform == 'darwin':
        value = probe('sysctl', '-n', 'hw.memsize')
        return int(value) if value.isdecimal() else None
    try:
        return os.sysconf('SC_PHYS_PAGES') * os.sysconf('SC_PAGE_SIZE')
    except (AttributeError, OSError, ValueError):
        return None


def native_requirements(models, device=None):
    if device == 'cpu' and 'text2video-zero' in models:
        yield 'Text2Video-Zero needs MPS or CUDA. Choose ModelScope for CPU video.'
    if any(ROOT.glob('.env*')):
        yield 'Use a clean checkout without hosted environment files.'
    version = re.match(r'v(\d+)\.(\d+)\.', probe('node', '--version'))
    if not version or int(version[1]) != 22 or int(version[2]) < 23:
        yield 'Use Node.js 22.23 or a newer 22.x release with npm.'
    if not shutil.which('npm'):
        yield 'Install npm alongside Node.js.'
    for name in ('pg_ctl', 'initdb', 'postgres'):
        try:
            path = binary(name)
        except ValueError:
            path = None
        if not path or not re.search(r'\b17\.', probe(path, '--version')):
            yield 'Install PostgreSQL 17 and put its bin directory on PATH.'
            break
    if models - {'musicvae'} and not shutil.which('uv'):
        yield 'Install uv to prepare the native Python workers.'
    if sys.platform == 'darwin' and models & {'vits', 'musicgen'} and not probe('xcode-select', '-p'):
        yield 'Install the Xcode Command Line Tools with xcode-select --install.'
    if models & {'modelscope', 'text2video-zero'}:
        if not re.search(r'\blibx264\b', probe('ffmpeg', '-hide_banner', '-encoders')) or not shutil.which('ffprobe'):
            yield 'Install FFmpeg with the libx264 encoder and FFprobe for video.'


def docker_requirements(models):
    from local_compose import GPU_MEDIA, needs_gpu
    if not probe('docker', 'compose', 'version', '--short'):
        yield 'Install Docker Engine with the Compose plugin.'
    else:
        endpoint = os.environ.get('DOCKER_HOST')
        if not endpoint or os.environ.get('DOCKER_CONTEXT'):
            endpoint = probe('docker', 'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}')
        if not endpoint.startswith('unix://'):
            yield 'Select a local Docker context using a Unix socket.'
        elif models & IMAGES and Path(endpoint[7:]).resolve() != Path('/var/run/docker.sock').resolve():
            yield 'Image workers need the local Docker context at /var/run/docker.sock.'
        else:
            api = probe('docker', '--host', endpoint, 'version', '--format', '{{.Server.APIVersion}}')
            if not re.fullmatch(r'\d+\.\d+', api):
                yield 'Start Docker Engine and check permission to access its local socket.'
            elif models & IMAGES and tuple(map(int, api.split('.'))) < (1, 45):
                yield 'Image workers need Docker Engine API 1.45 or newer for isolated result folders.'
            if api and models & GPU_MEDIA:
                # Parse a tiny offline fixture. This never pulls an image or starts a container.
                config = probe('docker', '--host', endpoint, 'compose', '-f', '-', 'config', '--format', 'json',
                               input_text='{"name":"check","services":{"worker":{"image":"test","gpus":"all"}}}')
                if '"gpus"' not in config:
                    yield 'Update Docker Compose to a version supporting gpus: all for media workers.'
    if needs_gpu(models) and not probe('nvidia-smi', '--query-gpu=name', '--format=csv,noheader'):
        yield 'These models require an NVIDIA GPU and drivers. Check nvidia-smi and NVIDIA Container Toolkit.'


def doctor(args, home, models):
    print('Old Models Local — ' + ('native' if args.native else 'Docker'))
    print('Included in the browser: Original VAE, DRAW, Efros–Leung, Image Quilting')
    if args.native:
        unsupported = models - NATIVE_MEDIA
        if unsupported:
            raise ValueError('Use --docker for these workers: ' + ', '.join(sorted(unsupported)))
        if args.port == args.db_port:
            raise ValueError('Choose different app and database ports.')
    print('Selected: ' + (', '.join(sorted(models)) if models else 'browser only'))
    problems = list(native_requirements(models, args.device) if args.native else docker_requirements(models))
    memory = memory_bytes()
    print('System memory: ' + (format_size(memory) if memory else 'unknown'))
    if args.native and 'text2video-zero' in models and (not memory or memory < 64 * 2**30):
        print('Text2Video-Zero was tested with 64 GiB of memory. Consider starting with ModelScope.')
    print('Data volume free: ' + format_size(shutil.disk_usage(storage_for(home)).free))
    if models:
        problems.extend(download_plan(models, home))
        print('Allow extra room for software and saved work. Run verify to check file contents.')
    else:
        print('Add model IDs or --all to check a larger installation.')
    if problems:
        for problem in problems:
            print('- ' + problem)
        raise ValueError('Resolve the setup issues above before installing.')
    print('Setup checks passed.')
