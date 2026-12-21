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

## Kubernetes

The [Helm chart](../deploy/helm/oldmodels-local) runs the same services as the Docker stack in one namespace, under the same names: `db`, `web`, `control` and `queue`. The control service runs each image attempt as a Kubernetes Job, with a Role limited to Jobs, their request Secrets and pod reads in that namespace. Nothing receives a Docker socket. **Kubernetes execution is experimental** and has run on one cluster with one card, as recorded below.

| Supported here | IDs |
| --- | --- |
| GPU workers | `sd-1-4`, `stylegan`, `vqgan-clip`, `dalle-mini`, `controlnet`, `sdxl` |
| CPU workers | `dcgan`, `pix2pix`, `biggan`, `aligndraw`, `attngan-coco`, `efros-leung`, `image-quilting`, `original-vae` |
| Browser | `original-vae`, `draw`, `efros-leung`, `image-quilting`, `musicvae` |

The four browser image models always run in the browser. Enabling `efros-leung`, `image-quilting` or `original-vae` adds their server-side worker as well, and a page then offers both. The chart refuses the other six server-side image models (`deepdream`, `ganbreeder`, `laion400m`, `dalle-mega`, `disco-diffusion` and server-side `draw`) and every server-side media worker.

### Requirements

- Kubernetes 1.28 or later, Helm 3 and kubectl. One amd64 node with an NVIDIA card and the NVIDIA device plugin, so the node advertises `nvidia.com/gpu`.
- A container registry that the build machine can push to and the nodes can pull from.
- A default StorageClass, or one named in the values. The claims total about 50 GiB for the full model set.
- Memory on the GPU node for one worker at a time. The SDXL worker may use up to 32 GiB and the other GPU workers up to 16 GiB.
- Docker on the build machine with at least 30 GiB of free disk.

The namespace needs Pod Security `baseline` or looser, because root init containers hand each volume to its non-root workload. A namespace ResourceQuota must allow about 15 GiB of memory requests and 96 GiB of memory limits for the full set, plus a few short-lived worker pods.

### Build and install

```sh
REGISTRY=registry.example.com/oldmodels-local TAG=v1 tools/k8s/build-push.sh
cp deploy/helm/oldmodels-local/values-example.yaml my-values.yaml
helm upgrade --install oldmodels deploy/helm/oldmodels-local -n oldmodels --create-namespace \
  -f my-values.yaml --set image.tag=v1
kubectl -n oldmodels logs -f job/oldmodels-fetch-1
kubectl -n oldmodels port-forward svc/web 4338:3000
```

The [build script](../tools/k8s/build-push.sh) builds the app, control and fetch images and one worker image per model family, with the same commands as the Docker install, and pushes them all under one tag. Pass model IDs to build a smaller set. It refuses a tag that already exists in the registry, because the chart pulls with `IfNotPresent` and receipts derive the image identity from the tag. Use a new tag for every build.

Edit the copied [example values](../deploy/helm/oldmodels-local/values-example.yaml) before installing. Keep the file under version control instead of repeating `--set` flags, since a forgotten flag on an upgrade turns a model off.

On each install and upgrade a Job downloads the weights onto a persistent volume with `./oldmodels download --docker` and verifies them against the same pins as a local install. The full set is about 30 GiB. Files that already match are only read again. GPU models stay unavailable until this Job finishes, and the prompt validator pods restart until their files are present.

Open [Old Models Local](http://127.0.0.1:4338/) through the port-forward. Single-user mode accepts only a loopback origin and checks the `Host` header, so keep the local port identical to `origin`, browse to `127.0.0.1` and not `localhost`, and do not add an ingress. The chart creates none.

### Values

| Value | Purpose |
| --- | --- |
| `image.registry`, `image.tag` | Required. Where the images were pushed and under which tag. |
| `expectedGpu` | Required with any GPU model. The card name that `nvidia-smi --query-gpu=name --format=csv,noheader` prints on the node. |
| `enabledModels` | The server-side image models to serve. Each adds its weights to the fetch Job and its worker template to the control service. |
| `experimentalGpu` | Models pinned to another GPU that may run on this one, as with `--experimental-gpu`. SDXL is pinned to an L4. |
| `nodeSelector`, `tolerations` | Applied to every pod and copied into every worker Job. Set them when the cluster mixes architectures or GPU and CPU nodes. |
| `runtimeClassName` | The RuntimeClass for GPU worker pods, often `nvidia`. Leave it empty when the node's default runtime already exposes the card. |
| `warm` | Keeps Stable Diffusion 1.4 loaded between attempts. It holds the card for up to `idleSeconds`. |
| `persistence`, `postgres.storage` | Volume sizes and classes. Choose them before the first install, since most cannot change later. |
| `security` | NetworkPolicies, and the ports and CIDRs allowed for DNS and the Kubernetes API. |
| `results.ttlHours` | Age at which an hourly CronJob deletes worker results. |
| `origin` | The loopback origin the browser uses. Change the port here and in the port-forward together. |

The [default values](../deploy/helm/oldmodels-local/values.yaml) document every setting. The chart fails at render time on a combination that cannot work, such as a GPU model without `expectedGpu`, a model without a worker template or a non-loopback origin.

### GPU, storage and network

The device plugin gives a whole card to one pod, so one GPU worker runs at a time and the next waits in `Pending`. Stable Diffusion 1.4 stays loaded for up to five idle minutes, and a request for another GPU model evicts it. Any other pod in the cluster that requests the card blocks every GPU model until it exits. Set `warm.enabled` to `false` if the card must be free between runs.

On a card under 16 GiB, SDXL keeps only the running module on the GPU (Diffusers model CPU offload). Without it, the fp32 VAE decode ran out of memory on 8 GiB with the UNet and text encoders still resident. Every module still runs on the GPU in the same precision. The Docker stack uses the same code. SDXL image-to-image still loads the whole pipeline onto the GPU and has not been tried on a card under 16 GiB.

The weights, the media library and the database each have a volume that survives `helm uninstall`, as does the generated Secret. Worker results live on a fourth volume, and an hourly CronJob deletes those older than a day. The volumes are `ReadWriteOnce` and shared by several pods, so everything runs on one node.

Worker pods get no network egress and accept connections only from the control service. Only the fetch Job reaches the internet, on port 443. These rules need a CNI that enforces NetworkPolicy. Pin DNS and API egress to your cluster's addresses with `security.dns` and `security.apiServer`.

### Upgrade and removal

Build under a new tag, then run the same `helm upgrade --install` with the new `image.tag`. The fetch Job runs again as `oldmodels-fetch-<revision>` and verifies the weights. `helm uninstall oldmodels -n oldmodels` removes the workloads and keeps the weights, library, database and Secret. Delete the namespace to remove those too.

`tests/test_k8s_chart.py` renders the chart and compares it with the Compose stack for the same models. It needs Helm and PyYAML, and no cluster.

### What has run here

In December 2026 each of the eleven models completed one preset through the API on one node with a single 8 GiB RTX 3060 Ti. Every output passed review, and the SD 1.4 recipe recorded the card as its GPU. Times include scheduling. The first SD 1.4 run includes loading the model, and the second reused the resident worker. SDXL ran as an experimental GPU port.

| Model | Device | Time |
| --- | --- | --- |
| SD 1.4, 50 PLMS steps | GPU | 57.5 s, then 14.7 s |
| SDXL base, 1024 px | GPU | 33.1 s |
| SDXL base and refiner, 1024 px | GPU | 62.2 s |
| StyleGAN, 1024 px | GPU | 49.1 s |
| DALL·E Mini | GPU | 46.9 s |
| VQGAN+CLIP, 100 iterations | GPU | 36.7 s |
| ControlNet canny, 512 px | GPU | 23.0 s |
| BigGAN, 512 px | CPU | 10.3 s |
| DCGAN | CPU | 8.5 s |
| pix2pix facades | CPU | 8.2 s |
| AttnGAN COCO | CPU | 8.2 s |
| alignDRAW | CPU | 6.2 s |

## Manual imports

The Mac set needs no manual imports. Four Docker workers need files from an authorized local copy. Preview the required paths and sizes without installing Docker or fetching any files.

```sh
./oldmodels download --docker --all --manual-only --plan
```

Choose only the workers you want. The paths below are relative to the folder passed to `--from`. Preserve the filenames and subfolders. The installer reads individual files and leaves the source archive untouched.

| Worker | Folder | What to supply |
| --- | --- | --- |
| `draw` | `draw/` | One server decoder named `weights.npz`. The [exporter](../services/workers/draw/export_checkpoint.py) accepts the [original checkpoint](../services/workers/draw/artifact-lock.json). Browser DRAW works independently. |
| `ganbreeder` | `ganbreeder/` | The four extracted [SavedModel files](../services/workers/ganbreeder/artifact-lock.json), including both files under `variables/`. |
| `deepdream` | `deepdream/` | Eight Caffe files in the [original network layouts](../services/workers/deepdream/networks.py). A separate download supplies 13 more files over HTTPS. |
| `cogvideo` | `media/cogvideo/` | The original `accession.json` and 11 [preserved files](../config/video-cogvideo-lock.json) for both stages, the upsampler and tokenizer. Allow about 44 GiB for this worker alone. |

<details>
<summary>All 25 paths relative to the archive folder</summary>

```text
draw/weights.npz

ganbreeder/saved_model.pb
ganbreeder/tfhub_module.pb
ganbreeder/variables/variables.data-00000-of-00001
ganbreeder/variables/variables.index

deepdream/bvlc_googlenet.caffemodel
deepdream/deploy.prototxt
deepdream/bvlc-alexnet/bvlc_alexnet.caffemodel
deepdream/places205-alexnet/places205CNN_iter_300000_upgraded.caffemodel
deepdream/places205-alexnet/deploy.prototxt
deepdream/places205-alexnet/places205CNN_mean.binaryproto
deepdream/places365-alexnet/alexnet_places365.caffemodel
deepdream/places365-googlenet/googlenet_places365.caffemodel

media/cogvideo/accession.json
media/cogvideo/cogvideo-stage1/latest
media/cogvideo/cogvideo-stage1/model_config.json
media/cogvideo/cogvideo-stage1/27000/mp_rank_00_model_states.pt
media/cogvideo/cogvideo-stage2/latest
media/cogvideo/cogvideo-stage2/model_config.json
media/cogvideo/cogvideo-stage2/38000/mp_rank_00_model_states.pt
media/cogvideo/cogview2-dsr/latest
media/cogvideo/cogview2-dsr/model_config.json
media/cogvideo/cogview2-dsr/20000/mp_rank_00_model_states.pt
media/cogvideo/icetk/ice_text.model
media/cogvideo/icetk/ice_image.pt
```

</details>

For example, put the eight DeepDream files under `$HOME/model-archive/deepdream/`. Replace `deepdream` with another ID to import that worker instead.

```sh
archive="$HOME/model-archive"
./oldmodels download --docker deepdream --manual-only --from "$archive" --plan &&
./oldmodels download --docker deepdream --manual-only --from "$archive"
```

The first command checks all eight paths and reads the files to verify SHA-256 without copying. It prefers an existing cached file and reports any missing or invalid files together. Move a bad cached file aside before retrying. The second command copies only missing files, checking each one before saving. Both commands stay offline. Without `--manual-only`, `--from` expects a complete local source for every uncached file.

Next run the usual setup for the same model. The download step uses HTTPS for any remaining files. DRAW, Ganbreeder and CogVideo already have their full sets after a successful manual import.

```sh
./oldmodels doctor --docker deepdream &&
./oldmodels download --docker deepdream &&
./oldmodels verify --docker deepdream &&
./oldmodels install --docker deepdream &&
./oldmodels start --docker deepdream
```

Check the relevant rights before redistributing any checkpoint. The installer never publishes model files.

## Files, backups and private storage

- The default data folder is `~/.local/share/oldmodels`. Pass the same `--home` outside the checkout every time if you move it. The native database, service keys, model files, worker environments and private output live there. MusicVAE reads its five ignored shards under `public/audio/checkpoints/mel_2bar_small` in this checkout.
- For an existing authorized copy, use `./oldmodels download vits --from /path/to/cache`. The example cache contains `media/vits/pretrained_ljs.pth`. A trusted HTTPS archive with the same layout can be used with `--mirror`. Files must match the expected size bounds and SHA-256 before installation. The importer refuses to overwrite a mismatched file. Move the bad copy aside first.
- Docker persists the database and output in project-specific named volumes. Back up those volumes as well as the home. Never put local settings, backups or generated outputs into source control.
- My media keeps up to 100 items and 256 MiB per owner, separately from the image allowance. In-flight server jobs reserve up to 16 MiB each. Results remain until removed or the account is deleted. Removing an item revokes access immediately and enqueues stored files for cleanup. A failed write is eligible for cleanup after one hour. The worker must be running to finish cleanup.

### Move a native Mac library to a clean checkout

Use the same Mac architecture, PostgreSQL 17 and [Apple silicon prerequisites](#apple-silicon) on the destination. Start with the same source revision. The example uses the starter set. For the full Mac set replace `musicvae vits` with `--all`. If you use a custom data folder, set `data` to that folder.

Run this from the old checkout. The backup contains private media and credentials. Keep it outside Git, and use a new folder each time. The copy includes the stopped database, local settings, saved work and cached models. It excludes the worker environments, which can contain paths specific to the old installation.

```sh
data="$HOME/.local/share/oldmodels"
backup="$HOME/oldmodels-backup"
shards="public/audio/checkpoints/mel_2bar_small"
test -f "$data/local.json" && grep -qx 17 "$data/postgres/PG_VERSION" &&
./oldmodels stop --native --home "$data" &&
./oldmodels verify --native musicvae vits --home "$data" &&
mkdir -m 700 "$backup" &&
rsync -a --exclude='/runtimes/' "$data/" "$backup/home/" &&
mkdir -p "$backup/$shards" &&
cp -p "$shards"/group1-shard[1-5]of5 "$backup/$shards/"
```

Move the backup to the destination if needed. From the fresh checkout, restore to a new data folder. The first `mkdir` stops the sequence if the target already exists. The local import restores all five MusicVAE shards into the checkout and checks them against the manifest. Installing dependencies can require internet access.

```sh
backup="$HOME/oldmodels-backup"
target="$HOME/oldmodels-restored"
test -f "$backup/home/local.json" && grep -qx 17 "$backup/home/postgres/PG_VERSION" &&
mkdir -m 700 "$target" &&
rsync -a "$backup/home/" "$target/" &&
./oldmodels download --native musicvae --from "$backup" --home "$target" &&
./oldmodels verify --native musicvae vits --home "$target" &&
./oldmodels doctor --native musicvae vits --home "$target" &&
./oldmodels install --native musicvae vits --home "$target" &&
./oldmodels start --native musicvae vits --home "$target"
```

Open **My media** and play a saved item. Keep the original and backup until you have confirmed the restored library. Use the same `--home "$target"` on future starts and stops.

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
