#!/usr/bin/env python3
"""Install the native VITS CPU port into one isolated, caller-selected venv."""
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

from prepare_audio import REPO, install_packages, main

SOURCE = REPO / "services/workers/audio"
LOCK = SOURCE / "artifact-lock.json"
PACKAGES = (
    "torch==2.5.1", "numpy==1.23.5", "scipy==1.10.1", "Cython==0.29.36",
    "setuptools==68.2.2", "wheel==0.41.2", "Unidecode==1.1.1",
    "phonemizer==3.3.0", "espeakng-loader==0.2.4",
)


def stage_vendor(target):
    """Copy only hash-checked original VITS files, avoiding generated code."""
    lock_data = LOCK.read_bytes()
    (target / LOCK.name).write_bytes(lock_data)
    for item in json.loads(lock_data)["source_files"]:
        name = Path(item["path"])
        if not str(name).startswith("vendor/vits/"):
            continue
        if ".." in name.parts:
            raise ValueError("Invalid vendor path")
        data = (SOURCE / name).read_bytes()
        if len(data) != item["bytes"] or hashlib.sha256(data).hexdigest() != item["sha256"]:
            raise ValueError("VITS source checksum mismatch")
        (target / name).parent.mkdir(parents=True, exist_ok=True)
        (target / name).write_bytes(data)


def install(target):
    python = install_packages(target, PACKAGES)
    destination = target / "share/oldmodels/audio"
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        stage = Path(temp) / "audio"
        stage.mkdir()
        stage_vendor(stage)
        vendor = stage / "vendor/vits"
        module = vendor / "monotonic_align"
        (module / "monotonic_align").mkdir()
        subprocess.run([python, "setup.py", "build_ext", "--inplace"], cwd=module, check=True)
        subprocess.run([python, "-B", "-c", "import monotonic_align, models, text"], cwd=vendor, check=True)
        backup = Path(temp) / "previous"
        if destination.exists():
            destination.rename(backup)
        try:
            stage.rename(destination)
        except BaseException:
            if backup.exists():
                backup.rename(destination)
            raise
    print(f"VITS CPU environment ready: {python}")


if __name__ == "__main__":
    main(install, __doc__)
