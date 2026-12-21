# Old Models Local

Explore historical image, audio and video models on your own computer. The timeline connects each model to its paper, date and provenance. You can synthesize a texture, draw a digit, make a melody, hear speech or render a short video.

Old Models Local runs on loopback and needs no [Old Models](https://www.oldmodels.org/) account. Once the software and selected model files are installed, you can generate offline. External papers and some illustrations in the archive still need an internet connection.

## Quick start on an Apple silicon Mac

Install Git, Xcode Command Line Tools, Node.js 22.23.x with npm, Python 3.10+, uv and PostgreSQL 17 command line tools. Video also needs FFmpeg with libx264 and FFprobe. The launcher manages its own database. Run these commands from Terminal as your usual user.

```sh
git clone https://github.com/dnlklr/oldmodels-local.git
cd oldmodels-local
```

For a first try, install the four browser image models plus MusicVAE and VITS. The two audio models need about 160 MiB of model files. Allow additional space for the software, its caches and your library.

```sh
./oldmodels doctor --native musicvae vits &&
./oldmodels download --native musicvae vits &&
./oldmodels install --native musicvae vits &&
./oldmodels start --native musicvae vits
```

Open [Old Models Local](http://127.0.0.1:4338/) once the server is ready. The **LOCAL** badge opens the installation guide. Leave Terminal open while you work. Press Control-C to stop. Next time you only need the start command.

## The full Mac set

The following 11 models have each completed a sample on a 64 GiB Apple silicon Mac. Hardware and settings affect performance, especially for video. Some implementations are ports of the historical code.

| Medium | Models |
| --- | --- |
| Image | Efros–Leung, Image Quilting, Original VAE, DRAW |
| Audio | MusicVAE, VITS, Riffusion, AudioLDM, MusicGen Small |
| Video | ModelScope, Text2Video-Zero |

For all 11, use the following commands in the project folder. Stop any running instance first. The model files take about 15 GiB. The first command checks the tools and estimates remaining space without downloading. Use `download --native --all --plan` for a breakdown by model.

```sh
./oldmodels doctor --native --all &&
./oldmodels download --native --all &&
./oldmodels install --native --all &&
./oldmodels verify --native --all &&
./oldmodels start --native --all
```

You can also select individual audio and video models. The [installation and model guide](docs/old-models-local.md) lists model IDs, performance observations, manual imports, backups and test commands.

## Other hardware

Linux with Docker and NVIDIA GPUs has experimental support for additional models. The [Docker guide](docs/old-models-local.md#linux-and-nvidia) explains the GPU profiles and the privileges the image controller requires. A [Helm chart](docs/old-models-local.md#kubernetes) runs fourteen of the image models on Kubernetes, also experimentally. Full Docker execution and the original CogVideo A100 worker still need hardware testing. See [manual imports](docs/old-models-local.md#manual-imports) for server DRAW, Ganbreeder, DeepDream and CogVideo. Preview the exact paths offline with `./oldmodels download --docker --all --manual-only --plan`.

## Privacy and files

Keep the service on loopback. Anyone who can reach this installation shares its library. The default private folder is `~/.local/share/oldmodels`. Stop the app before making a backup. MusicVAE also uses downloaded shards inside the checkout, which Git ignores.

Please keep personal media, database files, local settings and credentials out of issues and pull requests. For a bug report, include the model, operating system, hardware and a redacted error message.

## Sources and notices

[Third-party notices](THIRD_PARTY.md) point to the licenses and attribution shipped with the code and browser assets. Other model files come from their respective sources or your own authorized copies. Review the applicable terms for each model before use.
