# Sources and third-party notices

This repository includes code, browser assets and model metadata from a number of projects. The following links identify the notices shipped with those components. They apply to their respective components. This release does not assign a new project-wide license.

## Browser models and examples

- [Original VAE decoder](public/models/vae-kingma-2014/LICENSE.txt) and [DRAW decoder](public/models/draw-ericjang-2016/LICENSE.txt). The extraction code and artifact metadata are under [VAE](services/workers/vae) and [DRAW](services/workers/draw).
- [Magenta](public/audio/vendor/magenta-LICENSE) and [TensorFlow.js](public/audio/vendor/tensorflow-LICENSE) support MusicVAE. Its [manifest](config/audio-assets.json) records the downloads.
- [pix2pix example sources and attribution](public/sources/pix2pix/ATTRIBUTION.md).
- [SDXL license](public/licenses/sdxl-openrail-plus-plus-m.txt).

## Worker code

- [VITS](services/workers/audio/vendor/vits/LICENSE) and [Riffusion](services/workers/audio/vendor/riffusion/LICENSE).
- [DeepDream notice](services/workers/deepdream/NOTICE.md) and [license](services/workers/deepdream/GOOGLE-DEEPDREAM-LICENSE.txt).
- [BigGAN](services/workers/biggan/LICENSE.upstream), [Ganbreeder](services/workers/ganbreeder/LICENSE.upstream), [DRAW](services/workers/draw/LICENSE.upstream), [pix2pix](services/workers/pix2pix/AUTHOR-LICENSE.txt) and [pix2pix source attribution](services/workers/pix2pix/sources/ATTRIBUTION.md).
- [Disco Diffusion and embedded notices](services/workers/disco/vendor/disco-diffusion/disco.py), [CLIP](services/workers/disco/vendor/CLIP/LICENSE), [guided diffusion](services/workers/disco/vendor/guided-diffusion/LICENSE) and [ResizeRight](services/workers/disco/vendor/ResizeRight/LICENSE).
- [LAION-400M worker notice](services/workers/laion400m/evidence/LICENSE.txt).
- [AlignDRAW](https://huggingface.co/mediasynthesismuseum/aligndraw) and [AttnGAN](https://huggingface.co/mediasynthesismuseum/attngan-coco) are museum reconstructions. Their definitions and the additional AttnGAN configuration are fetched separately. The [artifact manifest](services/workers/museum/artifact-lock.json) records sources and checksums.

## Downloads

The launcher acquires selected files from publishers and preservation sources. Some files require manual import. The [configuration files](config), [image manifests](docs/archive) and individual [worker directories](services/workers) record the sources. Downloaded code, weights, datasets and other assets retain their own terms.
