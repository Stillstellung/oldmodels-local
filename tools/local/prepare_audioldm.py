#!/usr/bin/env python3
"""Install the native AudioLDM S-Full CPU worker in its own environment."""
import subprocess

from prepare_audio import install_packages, main

PACKAGES = (
    "torch==2.1.0", "torchaudio==2.1.0", "torchvision==0.16.0", "numpy==1.26.4", "scipy==1.11.4",
    "transformers==4.35.2", "huggingface-hub==0.20.3", "librosa==0.10.2.post1",
    "soundfile==0.12.1", "einops==0.7.0", "PyYAML==6.0.2", "ftfy==6.2.3",
    "torchlibrosa==0.1.0", "timm==0.9.12", "progressbar==2.5", "pandas==2.1.4",
    "chardet==5.2.0", "setuptools==68.2.2", "wheel==0.41.2",
)


def install(target):
    python = install_packages(target, PACKAGES)
    subprocess.run([python, "-B", "-c", "import torch, torchaudio, torchlibrosa, timm"], check=True)
    print("AudioLDM environment ready")


if __name__ == "__main__":
    main(install, __doc__)
