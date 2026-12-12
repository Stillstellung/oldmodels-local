# Old Models Local

Each installation has one local owner. Anyone who can reach the app on the machine can access that library. Keep it on loopback.

## Apple Silicon

If you already installed the full Mac set, run this in the checkout.

```sh
./oldmodels start --native --all
```

Open [Images](http://127.0.0.1:4338/), [Audio](http://127.0.0.1:4338/audio), [Video](http://127.0.0.1:4338/video) or [My media](http://127.0.0.1:4338/media). The launcher verifies the files, checks the workers, starts a private PostgreSQL database and then prints the link. Expect a delay on the first launch. Press Ctrl-C in the launch terminal or run `./oldmodels stop --native` from another terminal in the checkout to stop the app and database. Saved work persists across launches.

For a new installation use a clean checkout without hosted environment files, Node 22.23.x, npm, Python 3.10+, uv, PostgreSQL 17 command line tools, FFmpeg with FFprobe, and the macOS developer command line tools. The launcher also runs with the stock Python 3.9 on the test Mac. Worker interpreters are isolated. The seven media checkpoints need about 15 GiB in total. Allow additional room for packages, caches, temporary files and saved output.

```sh
./oldmodels doctor --native --all
./oldmodels download --native --all --plan
./oldmodels download --native --all
./oldmodels install --native --all
./oldmodels verify --native --all
./oldmodels start --native --all
```

Run `doctor` with the same model IDs you plan to install. Without any IDs it checks the browser-only setup. It inspects local tools and cached file sizes without reading the full model files. Use `verify` to check the hashes. Downloads count shared files once and store MusicVAE in the checkout. All other model files use the data folder. Leave extra space for software, caches and saved work.

Replace `--all` with a space-separated list of models to run a smaller installation. For example, use `musicvae vits` at each step for melodies and speech. The four browser image models are included even when you specify no workers. An unavailable native worker is reported and disabled. The app does not send the job to a hosted provider. Use `--port` and `--db-port` to change the loopback ports from 4338 and 55438.

### What has run here

The checks below used synthetic inputs on a 64 GiB Apple Silicon Mac. They show that one example worked for each listed method. Different hardware, seeds, settings and runtime builds can change the output. These are local ports. The controls include models that need a different machine and keep unavailable generation buttons disabled.

| Model | Execution | Check |
| --- | --- | --- |
| Original VAE and DRAW | Chrome CPU | Seed 42 matched both 28 × 28 reference images pixel for pixel. |
| Efros–Leung and Image Quilting | Chrome CPU | Both generated nonconstant 128 × 128 textures. |
| MusicVAE | Browser | Generated two bars, saved the original sequence, MIDI, recipe and synthesized WAV. Played for four seconds after a library reload. |
| VITS | CPU | Generated 22.05 kHz mono speech through the local queue. |
| MusicGen Small | Metal and CPU | Verified a five-second 32 kHz sample with Metal generation and CPU EnCodec decoding. A separate CPU-only test passed. |
| Riffusion v1 | Metal and CPU | Verified a 5.11-second 44.1 kHz sample with the original inverse mel and Griffin–Lim decoder on CPU. The original PyTorch build lacks Metal memory counters. |
| AudioLDM S-Full | CPU | Verified a five-second 16 kHz sample with 20 diffusion steps. |
| ModelScope | Metal | Generated, saved and inspected a two-second 256 × 256 H.264 clip with 16 frames and byte-range playback. Ten steps took about 131 seconds. |
| Text2Video-Zero | Metal | Verified eight distinct 512 × 512 frames, 4 fps, two seconds of H.264, and the model checker. The first trial hit 300 seconds. The longer trial took 367 seconds and sampled 45.08 GiB of Metal driver allocations. Prefer 64 GiB for this profile. |
| Original CogVideo | NVIDIA A100 profile | Dedicated worker with Chinese text input. Requires a verified archive import. Hardware validation is outstanding. |

Local audio and video recipes report the actual device, dependencies and differences from the reference implementation where available. The long local diffusion jobs can take up to 15 minutes before timeout. See [native audio details](local-media-native.md) for the VITS and MusicGen adaptations. Historical fidelity and reproducible execution are separate questions.

## Linux and NVIDIA

Use a local Docker Engine with Compose v2 supporting `gpus: all`, a local Unix socket at `/var/run/docker.sock`, and NVIDIA Container Toolkit for GPU jobs. Image workers need Docker Engine API 1.45 or newer. Start with one worker family. Only the image controller receives the Docker socket, which gives it privileged access to the host. Use a trusted, dedicated machine. The web app has one loopback port. The database and queue are private. The generated configuration is passed to Compose on stdin.

```sh
./oldmodels doctor --docker sd-1-4 vits
./oldmodels download --docker sd-1-4 vits --plan
./oldmodels download --docker sd-1-4 vits
./oldmodels install --docker sd-1-4 vits
./oldmodels start --docker sd-1-4 vits
./oldmodels stop --docker
```

`./oldmodels download --docker --all --plan` inventories the 28 runnable candidates and lists manual imports without fetching them. **Full Docker execution is unverified.** The Compose schema, manifests and worker registration have been checked. Build and run on the target hardware before claiming support. Avoid mixing builds from different checkouts on one Docker daemon because tags are local to the daemon.

| Image group | IDs |
| --- | --- |
| Browser alternatives | `original-vae`, `draw`, `efros-leung`, `image-quilting` |
| Other workers | `dcgan`, `biggan`, `deepdream`, `pix2pix`, `ganbreeder`, `aligndraw`, `attngan-coco`, `stylegan`, `dalle-mini`, `vqgan-clip`, `sd-1-4`, `controlnet` |
| Additional GPU profiles | `laion400m`, `dalle-mega`, `disco-diffusion`, `sdxl` |

The [catalog](../services/k8s/control/catalog.json) maps 20 image models to 36 presets. An explicit experimental GPU port is available for the last four models. Specify the same option at install and start, for example `--experimental-gpu disco-diffusion,laion400m`, along with the corresponding model IDs. Only Disco and LAION change CUDA build arguments. Test the pinned dependencies and memory on the target GPU. The image controller retains the historical checks on inputs and the SD 1.4 output checker.

The queue checks readiness for each model independently. If one media worker fails during startup, other ready workers remain available. Use `docker compose ls` to identify the running project and `docker ps -a` to check container status.

The eight media IDs are `musicvae`, `vits`, `riffusion`, `audioldm`, `musicgen`, `modelscope`, `text2video-zero` and `cogvideo`. Each server-side Docker media worker runs offline with a dedicated job inbox and read-only model mount. The trusted queue holds database access. These workers run one process per attempt. Media inference is serialized with active image work.

## Files, backups and private storage

- The default data folder is `~/.local/share/oldmodels`. Pass the same `--home` outside the checkout every time if you move it. The native database, service keys, model files, worker environments and private output live there. MusicVAE reads its five ignored shards under `public/audio/checkpoints/mel_2bar_small` in this checkout.
- For an existing authorized copy, use `./oldmodels download vits --from /path/to/cache`. The example cache contains `media/vits/pretrained_ljs.pth`. A trusted HTTPS archive with the same layout can be used with `--mirror`. Files must match the expected size bounds and SHA-256 before installation. The importer refuses to overwrite a mismatched file. Move the bad copy aside first.
- The server versions of DRAW, Ganbreeder and DeepDream need 13 manual files between them. Original CogVideo needs a separate accession and preserved files. The browser DRAW decoder works independently. Check the relevant rights before redistributing any checkpoint. The installer does not publish files.
- Native backups should be taken after a clean shutdown. Preserve the private folder, database and local settings together. Restore to an empty home using the same PostgreSQL major version. Reinstall runtimes after moving to a different location. Docker persists the database and output in project-specific named volumes. Back up those volumes as well as the home. Never put local settings, backups or generated outputs into source control.
- My media keeps up to 100 items and 256 MiB per owner, separately from the image allowance. In-flight server jobs reserve up to 16 MiB each. Results remain until removed or the account is deleted. Removing an item revokes access immediately and enqueues stored files for cleanup. A failed write is eligible for cleanup after one hour. The worker must be running to finish cleanup.

## Development checks

Use Node 22.23.x, npm and Python 3.10 or later in a clean checkout.

```sh
npm ci
npm run check
npm run build
python3 -B -m unittest discover -s tests -p 'test_*.py'
./oldmodels download --native --all --plan
./oldmodels download --docker --all --plan
```

For the optional browser test, start the full Mac set first. With Playwright, Chrome and WebKit installed, run this command in a second terminal.

```sh
OLD_MODELS_TEST_URL=http://127.0.0.1:4338 node tests/browser/local-guide.mjs --local
```
