#!/usr/bin/env python3
"""Install the native MusicGen Small MPS/CPU port in an isolated venv."""
import subprocess

from prepare_audio import install_packages, main

PACKAGES = (
    "torch==2.1.0", "torchaudio==2.1.0", "torchvision==0.16.0", "numpy==1.26.4", "scipy==1.11.4",
    "transformers==4.35.2", "huggingface-hub==0.20.3", "librosa==0.10.2.post1",
    "soundfile==0.12.1", "einops==0.7.0", "PyYAML==6.0.2", "ftfy==6.2.3", "av==12.3.0",
    "torchtext==0.16.0", "flashy==0.0.2", "hydra-core==1.3.2", "hydra-colorlog==1.2.0",
    "julius==0.2.7", "num2words==0.5.13", "sentencepiece==0.2.0", "spacy==3.7.6",
    "demucs==4.0.1", "encodec==0.1.1", "torchmetrics==1.3.2", "protobuf==4.25.3",
    "torchdiffeq==0.2.4", "pesq==0.0.4", "pystoi==0.4.1", "click==8.1.8", "setuptools==68.2.2",
    "wheel==0.41.2",
)


def install(target):
    python = install_packages(target, PACKAGES)
    subprocess.run([python, "-B", "-c", "import torch, torchaudio, torchtext, transformers"], check=True)
    print(f"MusicGen Small environment ready: {python}")


if __name__ == "__main__":
    main(install, __doc__)
