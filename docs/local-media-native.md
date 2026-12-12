# Native speech and music on Apple Silicon

Use a clean checkout without hosted environment files. You need Node 22.23 or a newer 22.x release, npm, Python 3.10+, uv, PostgreSQL 17 tools, and the macOS command-line developer tools to compile the VITS alignment extension. The installer creates separate Python 3.10 environments for VITS and MusicGen. MusicVAE runs in the browser.

```sh
./oldmodels doctor --native musicvae vits musicgen
./oldmodels download musicvae vits musicgen --plan
./oldmodels download musicvae vits musicgen
./oldmodels verify musicvae vits musicgen
./oldmodels install musicvae vits musicgen --native
./oldmodels start musicvae vits musicgen --native --device mps
```

Open [Audio](http://127.0.0.1:4338/audio) and choose a model. To run just one model, use its ID alone in each command. To run MusicGen on the CPU, pass `--device cpu` to `start`. VITS always runs on the CPU. Stop the foreground app with Ctrl-C.

The three models need about 2 GiB of model files in addition to the application and Python packages. If the publisher download fails, import an authorized copy with `./oldmodels download vits musicgen --from /path/to/archive`. The archive should contain `media/vits/pretrained_ljs.pth` and the `media/extra/{musicgen,t5-base}` directories. The installer checks sizes and SHA-256 digests and refuses to replace an existing invalid file. Keep your copies outside Git. The default home is `~/.local/share/oldmodels`. To change it, pass the same `--home` directory to each command. MusicVAE shards are served from the checkout’s ignored public checkpoint directory.

## Verify the workers without generating audio

```sh
home="$HOME/.local/share/oldmodels"
export OLD_MODELS_MEDIA_ROOT="$home/models/media"
"$home/runtimes/vits/bin/python" -B -m services.workers.media_cli --check vits --device cpu
"$home/runtimes/musicgen/bin/python" -B -m services.workers.media_cli --check musicgen --device mps
```

The preflight verifies the device, archived files and imported dependencies. For an end-to-end check, play a generated clip, download the WAV and recipe, reload **My media** and confirm that the clip plays again. Delete the test clip there. For MusicVAE, generate a two-bar melody, play it and save or export the MIDI file.

## Reading a local receipt

- **VITS** uses the LJSpeech checkpoint with native phonemizer 3.3.0 and packaged eSpeak NG. Pronunciation can differ from the archival executable. The bundled VITS source is checked before the extension builds in the dedicated environment.
- **MusicGen Small** uses the pinned AudioCraft source, original checkpoint, T5 encoder and 32 kHz EnCodec decoder. The local CPU and Metal ports use PyTorch attention. Metal runs the music model in float32 and sends the generated tokens to the CPU decoder because PyTorch 2.1 lacks the Metal weight-normalization operation. The recipe lists these changes and the hashes of the adapted temporary sources. The original archive stays unchanged.
- **Memory** is reported as peak process RSS and, on Metal, a sample of peak driver allocations every 100 ms. These figures overlap on unified memory. Read them separately. Wall time includes per-attempt file verification.

The native workers use the `local-port` profile. A matching seed does not guarantee an identical waveform across devices.
