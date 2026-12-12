#!/usr/bin/env python3
"""Install Riffusion's native Apple Silicon or CPU interpreter."""
import subprocess

from prepare_audio import install_packages, main

# Keep the historical torchaudio InverseMelScale, including the original
# iterative reconstruction. Later torchaudio versions use another solver.
PACKAGES = (
    "torch==1.13.1", "torchaudio==0.13.1", "numpy==1.23.5", "scipy==1.10.1",
    "diffusers==0.12.1", "transformers==4.26.1", "huggingface-hub==0.20.3",
    "accelerate==0.16.0", "Pillow==9.5.0", "pydub==0.25.1", "safetensors==0.4.5",
    "setuptools==69.5.1",
)


def install(target):
    python = install_packages(target, PACKAGES)
    subprocess.run([python, "-B", "-c",
                    "from diffusers import StableDiffusionPipeline; import torch, torchaudio"],
                   check=True)
    print(f"Riffusion environment ready at {python}")


if __name__ == "__main__":
    main(install, __doc__)

