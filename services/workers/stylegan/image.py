"""Modern Modal control Python alongside the original image's Python/TF1 stack."""
import modal
from pathlib import Path

CODE_REVISION = '1e0d5c781384ef12b50ef20a62fee5d78b38e88f'
BASE_IMAGE = 'tensorflow/tensorflow@sha256:7ad742cbb2c77a40d0996ec08345dff54fe25f39428486e5f41c69db04b6d17b'
LEGACY_PYTHON = '/usr/bin/python3'

if not getattr(modal, "_oldmodels_shim", False):
    # The official 1.15.5-gpu-py3 image supplies Python 3.6, CUDA 10.0 and TF1.
    # Modal uses its added Python 3.10; legacy code runs only in a subprocess.
    base_image = (
        modal.Image.from_dockerfile(str(Path(__file__).with_name('Dockerfile')), add_python='3.10')
        .entrypoint([])
        .run_commands(
            '/usr/bin/python3 -m pip install --no-cache-dir Pillow==8.4.0 requests==2.27.1 scipy==1.5.4',
            '/usr/bin/python3 -c "import sys,tensorflow,numpy,PIL,scipy; assert tensorflow.__version__ == \'1.15.5\'; print(sys.version, tensorflow.__version__, numpy.__version__)"',
        )
        .env({'TF_CPP_MIN_LOG_LEVEL': '2', 'PYTHONNOUSERSITE': '1'})
    )

    DIRECTORY = Path(__file__).parent
    worker_image = (
        base_image
        .add_local_file(str(DIRECTORY / 'stage.py'), '/opt/stylegan-worker/stage.py', copy=True)
        .add_local_file(str(DIRECTORY / 'controls.py'), '/opt/stylegan-worker/controls.py', copy=True)
        .add_local_file(str(DIRECTORY / 'domain_controls.py'), '/opt/stylegan-worker/domain_controls.py', copy=True)
        .add_local_file(str(DIRECTORY / 'runner.py'), '/opt/stylegan-worker/runner.py', copy=True)
        .run_commands('python /opt/stylegan-worker/stage.py')
        .add_local_file(str(DIRECTORY.resolve().parents[2] / 'public/sources/stylegan/domains.json'), '/opt/stylegan/domains.json', copy=True)
        .add_local_file(str(DIRECTORY / 'stage_domains.py'), '/opt/stylegan-worker/stage_domains.py', copy=True)
        .run_commands('python /opt/stylegan-worker/stage_domains.py')
        .run_commands('/usr/bin/python3 -c "import sys; sys.path.insert(0, \'/opt/stylegan/code\'); import dnnlib.tflib, training.networks_stylegan; print(\'Original StyleGAN imports verified; checkpoint not loaded\')"')
    )
else:  # Kubernetes builds the image from deploy/docker/worker-stylegan.Dockerfile
    base_image = None
    worker_image = None
