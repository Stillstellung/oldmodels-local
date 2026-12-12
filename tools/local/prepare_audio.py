"""Shared isolated Python setup for native audio workers."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys

REPO = Path(__file__).resolve().parents[2]


def install_packages(target, packages):
    if target.is_relative_to(REPO):
        raise ValueError("Choose an environment outside the checkout")
    if not shutil.which("uv"):
        raise ValueError("Install uv to prepare the native audio environment")
    python = target / "bin/python"
    if not (target / "pyvenv.cfg").is_file():
        if target.exists() and any(target.iterdir()):
            raise ValueError("Select an empty directory or a dedicated audio environment")
        subprocess.run(["uv", "venv", "--python", "3.10", str(target)], check=True)
    # Resolve the venv itself but keep its interpreter symlink intact.
    subprocess.run([python, "-c",
                    "import sys; assert sys.prefix != sys.base_prefix and sys.version_info[:2] == (3, 10)"],
                   check=True)
    subprocess.run(["uv", "pip", "install", "--python", python, *packages], check=True)
    return python


def main(install, description):
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("venv", type=Path)
    try:
        install(parser.parse_args().venv.expanduser().resolve())
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
