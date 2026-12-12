#!/usr/bin/env python3
"""Populate the models volume for the families a deployment enables.

recover.py already does the hard part: bounded, atomic, hash-gated, resumable
downloads that refuse to overwrite a file that does not match. What it lacks is
an input manifest wide enough to boot a worker, because docs/archive/*-plan.json
were scoped to "recoverable from the open internet on 2026-09-07" rather than to
"everything a worker needs".

So this assembles a per-model manifest from the pins already committed to the
repository, never from new constants: the recovery plans, and the per-worker
lock files. Some conversions require locally prepared files marked with a null URL.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from recover import recover  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
PLANS = (REPO / "docs/archive/recovery-plan.json", REPO / "docs/archive/recovery-support-plan.json")

# Kept for CLI compatibility. Every learned checkpoint now lives outside the image.
BUILD_TIME_ONLY = set()

VQGAN_LOCK = REPO / "services/workers/vqgan_clip/artifacts.lock.json"


def _vqgan_entries() -> list[dict]:
    lock = json.loads(VQGAN_LOCK.read_text())
    vq = lock["weights"]["vqgan_imagenet_f16_16384"]
    clip = lock["weights"]["clip_vit_b_32"]
    # Destination paths are the two directories the chart mounts into the
    # worker's own stage root; runtime.py resolves artifacts relative to it.
    return [{"model_id": "vqgan-clip", "path": f"vqgan/checkpoints/{vq['staged_yaml_name']}",
             "url": vq["yaml_url"], "sha256": vq["sha256_yaml_local"],
             "bytes": None, "maximum_bytes": 1_048_576},
            {"model_id": "vqgan-clip", "path": f"vqgan/checkpoints/{vq['staged_ckpt_name']}",
             # The publisher serves no checksum; this is the author preservation
             # mirror the lock records, gated on the digest of the accepted bytes.
             "url": vq["ckpt_mirror_url"], "sha256": vq["sha256_ckpt_local"],
             "bytes": None, "maximum_bytes": 1_200_000_000},
            {"model_id": "vqgan-clip", "path": f"vqgan/clip_weights/{clip['staged_name']}",
             "url": clip["url"], "sha256": clip["sha256"],
             "bytes": None, "maximum_bytes": 400_000_000}]


def _dalle_mini_word_asset_path() -> str:
    source = (REPO / "services/workers/dalle_mini/word_stage.py").read_text()
    values = dict(re.findall(r"^(REVISION|NAME)='([^']+)'$", source, re.M))
    return f"dalle-mini/dalle-mini/{values['REVISION']}/{values['NAME']}"


def _plan_entries(plan_key: str) -> list[dict]:
    entries = []
    seen = set()
    for plan in PLANS:
        for entry in json.loads(plan.read_text())["entries"]:
            if entry.get("model_id") == plan_key and entry["path"] not in seen:
                seen.add(entry["path"])
                entries.append({key: entry[key] for key in
                                ("model_id", "path", "url", "sha256", "bytes", "maximum_bytes")})
    return entries


def _lock_entries(lock: Path, prefix: str, model_id: str) -> list[dict]:
    data = json.loads(lock.read_text())
    artifacts = data.get("artifacts") or data.get("files") or []
    return [{"model_id": model_id,
             "path": f"{prefix}/{Path(item['path']).name}",
             "url": item["url"], "sha256": item["sha256"], "bytes": item["bytes"],
             "maximum_bytes": int(item["bytes"] * 1.05) + 4096}
            for item in artifacts]


def _entries(model):
    """Resolve immutable pins without downloading or loading any weights."""
    import runpy
    workers = REPO / "services/workers"

    def lock(family, filename="artifact-lock.json"):
        return json.loads((workers / family / filename).read_text())

    def item(path, url, sha, size, cap=None):
        if not isinstance(sha, str) or not re.fullmatch("[a-f0-9]{64}", sha):
            raise ValueError("Missing artifact digest for " + path)
        return {"model_id": model, "path": path, "url": url, "sha256": sha,
                "bytes": size, "maximum_bytes": size or cap}

    def hf(info, prefix, flatten=False):
        for f in info["files"]:
            path = f["path"]
            url = f"https://huggingface.co/{info['repo']}/resolve/{info['revision']}/{path}"
            yield item(prefix + "/" + (Path(path).name if flatten else path),
                       url, f["sha256"], f["size"])

    if model in ("efros-leung", "image-quilting"):
        return  # Non-parametric texture synthesis.
    if model == "sd-1-4":
        yield from _plan_entries("sd14")
        yield from _lock_entries(workers / "laion400m/safety-lock.json", "sd14/safety", model)
    elif model == "controlnet":
        # Its admission pins the same CLIP revision as SD1.4. Installing
        # ControlNet alone must also populate the CPU controller tokenizer.
        for f in _plan_entries("sd14"):
            if f["path"].startswith("sd14/clip-vit-large-patch14/") and f["path"].endswith((".txt", ".json")):
                yield f
        for c in lock(model)["components"]:
            yield from hf(c, "controlnet/" + c["name"])
        qr = lock(model, "artifact-lock-qrmonster.json")["components"][0]
        yield from hf(qr, "controlnet/qr-monster", flatten=True)
    elif model == "sdxl":
        yield from hf(lock("sdxl"), "sdxl/model")
        yield from hf(lock("sdxl_refiner"), "sdxl-refiner/model")
    elif model in ("aligndraw", "attngan-coco"):
        yield from hf(lock("museum")[model], "museum/" + model)
    elif model == "ganbreeder":
        # The source archive is not a SavedModel folder. Only the four approved
        # extracted files can be imported. Never unpack an arbitrary user tar.
        for name, data in lock(model)["files"].items():
            yield item("ganbreeder/" + name, None, data["sha256"], data["bytes"])
    elif model == "biggan":
        data = lock(model)
        yield item("biggan/pytorch_model_512.bin", data["source_url"], data["source_sha256"], data["source_bytes"])
        yield item("biggan/config.json", data["config_url"], data["config_sha256"], None, 65536)
    elif model == "draw":
        # Reproducibly exported by services/workers/draw/export_checkpoint.py.
        data = lock("draw")["decoder"]
        yield item("draw/weights.npz", None, data["sha256"], data["bytes"])
    elif model == "original-vae":
        data = lock("vae")
        yield item("vae/weights.tar.gz", data["url"], data["sha256"], data["bytes"])
    elif model == "dcgan":
        yield from _plan_entries("dcgan")
    elif model == "pix2pix":
        pins = runpy.run_path(str(workers / "pix2pix/stage.py"))
        yield item("pix2pix/facades_label2photo.pth", pins["WEIGHTS_URL"], pins["WEIGHTS_SHA"], pins["WEIGHTS_BYTES"])
        yield item("pix2pix/networks.py", pins["CODE_URL"], pins["CODE_SHA"], None, 100000)
        for f in lock(model, "edges-lock.json")["models"].values():
            yield item("pix2pix-edges/" + f["filename"], f["url"], f["sha256"], f["bytes"])
    elif model == "stylegan":
        base = "https://nvlabs-fi-cdn.nvidia.com/stylegan/networks/karras2019stylegan-"
        f = lock("stylegan")
        yield item("stylegan/ffhq.pkl", base+"ffhq-1024x1024.pkl", f["sha256"], f["byte_size"])
        for domain in json.loads((REPO / "public/sources/stylegan/domains.json").read_text())["domains"]:
            name, width, height = domain["domain"], domain["width"], domain["height"]
            yield item(f"stylegan/{name}.pkl", f"{base}{name}-{width}x{height}.pkl",
                       domain["weights_sha256"], domain["weights_bytes"])
    elif model == "deepdream":
        # Preserve author filenames unless the runtime explicitly expects
        # deploy.prototxt. Legacy HTTP-only and archive-only sources are imported
        # locally as extracted files, never unverified executable archives.
        pins = runpy.run_path(str(workers / "deepdream/networks.py"))
        nets = pins["NETWORKS"]
        base = "https://raw.githubusercontent.com/"
        google = json.loads((REPO / "public/sources/deepdream/networks.json").read_text())["networks"][0]
        yield item("deepdream/bvlc_googlenet.caffemodel", None, google["checkpoint_sha256"], google["checkpoint_bytes"])
        yield item("deepdream/deploy.prototxt", None, google["prototxt_sha256"], None, 100000)
        yield item("deepdream/dream.ipynb", base+"google/deepdream/bbc2ddf9e7632cc3f4d3e70211e85ae7169f366f/dream.ipynb",
                   "96c829d1e7d231850504c4cae3fd4d34c35cecc86fd626c00344834bedfb88f7", None, 1000000)
        for name, spec in nets.items():
            prefix = "deepdream/" + name + "/"
            yield item(prefix+spec["filename"], spec.get("mirror_url"), spec["checkpoint_sha256"], spec["checkpoint_bytes"])
            proto, mean = spec.get("prototxt_url"), spec.get("mean_url")
            if name.startswith("places365"):
                src = base+"CSAILVision/places365/"+pins["PLACES_REVISION"]+"/"
                proto, mean = src+spec["prototxt_filename"], src+"places365CNN_mean.binaryproto"
            elif name == "bvlc-alexnet":
                src = base+"BVLC/caffe/"+spec["source_revision"]+"/"
                proto, mean = src+"models/bvlc_alexnet/deploy.prototxt", src+"python/caffe/imagenet/ilsvrc_2012_mean.npy"
            yield item(prefix+"deploy.prototxt", proto, spec["prototxt_sha256"], None, 100000)
            yield item(prefix+spec.get("mean_filename", "places365CNN_mean.binaryproto"), mean,
                       spec.get("mean_sha256", pins["PLACES_MEAN_SHA256"]), None, 2000000)
    elif model == "laion400m":
        data = lock("laion400m")
        yield item("laion400m/model.ckpt", data["url"], data["sha256"], data["bytes"])
        staging = runpy.run_path(str(workers / "laion400m/staging.py"))
        for name, url, size, sha in staging["SMALL_FILES"]:
            yield item("laion400m/"+name, url, sha, size)
    elif model == "disco-diffusion":
        yield from _plan_entries("disco")
    elif model == "vqgan-clip":
        yield from _vqgan_entries()
    elif model in ("dalle-mini", "dalle-mega"):
        data = (lock("dalle_mini", "artifact-files.json") if model == "dalle-mini" else
                json.loads((REPO / "config/dalle-mega-artifact-files.json").read_text()))
        for f in data["artifacts"]:
            yield item("dalle-mini/"+f["path"], f["url"], f["sha256"], f["bytes"])
        word = next(f for f in _plan_entries("dalle-mini") if f["path"].endswith("enwiki-words-frequency.txt"))
        yield {**word, "path": _dalle_mini_word_asset_path()}
    else:
        raise ValueError("Unknown model " + model)


def manifest_for(models: list[str]) -> dict:
    entries = {}
    for model in models:
        for entry in _entries(model):
            path = entry["path"]
            if path in entries and entries[path]["sha256"] != entry["sha256"]:
                raise ValueError("Conflicting artifact pins for " + path)
            entries[path] = {**entry, "model_id": model}
    return {"version": 1, "maximum_total_bytes": sum(e["maximum_bytes"] for e in entries.values()),
            "entries": list(entries.values())}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--models", required=True, help="comma-separated model ids")
    parser.add_argument("--destination", type=Path, required=True)
    parser.add_argument("--report", type=Path)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    models = [item.strip() for item in args.models.split(",") if item.strip()]
    plan = manifest_for([name for name in models if name not in BUILD_TIME_ONLY])
    total = sum(entry["bytes"] or entry["maximum_bytes"] for entry in plan["entries"])
    print(json.dumps({"models": models, "artifacts": len(plan["entries"]),
                      "bytes": total,
                      "build_time_only": sorted(set(models) & BUILD_TIME_ONLY)}), flush=True)
    if args.dry_run:
        return 0
    if not plan["entries"]:
        print("No learned weights required")
        return 0
    args.destination.mkdir(parents=True, exist_ok=True)
    results = []
    for entry in plan["entries"]:
        if entry["url"] is None and not (args.destination / entry["path"]).exists():
            result = {"path": entry["path"], "status": "failed", "error_type": "LocalImportRequired"}
        else:
            result = recover(entry, args.destination.absolute())
        results.append(result)
        print(json.dumps(result), flush=True)
    if args.report:
        args.report.write_text(json.dumps({"results": results}, indent=2) + "\n")
    failed = [item for item in results if item["status"] == "failed"]
    if failed:
        print(f"{len(failed)} artifact(s) failed verification", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
