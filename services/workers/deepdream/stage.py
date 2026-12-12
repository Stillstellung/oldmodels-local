"""Offline DeepDream layout. The runtime rechecks all hashes on load."""
import json
from pathlib import Path

from .networks import (NETWORKS, EXTRA_NETWORKS, PLACES_REVISION, PLACES_MEAN_SHA256,
                       PLACES_MEAN_BGR, extra_inventory)


def layout(root, models):
    root.mkdir(parents=True, exist_ok=True)
    for file in ("bvlc_googlenet.caffemodel", "deploy.prototxt", "dream.ipynb"):
        (root / file).symlink_to(models / file)
    # These values correspond to the archived public GoogLeNet reference.
    (root / "inventory.json").write_text(json.dumps({
        "checkpoint_sha1": "405fc5acd08a3bb12de8ee5e23a96bec22f08204",
        "checkpoint_sha256": "6f7101e3a2183738a7125a0c5021ba82a1feb4228c5ca0924d991b6daf6f6fad",
        "checkpoint_bytes": 53533754, "prototxt_git_blob": "50b54a9f3c17a38bb399b818e9b4acd3d95c19c6",
        "prototxt_sha256": "fa36cd4112a3240a29600a5aa35333f31bec33daa1a6085b0af308a9f50f0c50",
        "notebook_git_blob": "39b50372ffae97cc77f76a355f087debe9be40fb",
        "notebook_sha256": "96c829d1e7d231850504c4cae3fd4d34c35cecc86fd626c00344834bedfb88f7",
        "checkpoint_source": "http://dl.caffe.berkeleyvision.org/bvlc_googlenet.caffemodel",
    }))
    for name, spec in NETWORKS.items():
        destination = root / name
        destination.mkdir()
        mean = spec.get("mean_filename", "places365CNN_mean.binaryproto")
        for file in (spec["filename"], "deploy.prototxt", mean):
            (destination / file).symlink_to(models / name / file)
        inventory = extra_inventory(name, spec) if name in EXTRA_NETWORKS else json.dumps({
            "network_id": name, "checkpoint_sha256": spec["checkpoint_sha256"],
            "checkpoint_bytes": spec["checkpoint_bytes"],
            "checkpoint_source": "http://places2.csail.mit.edu/models_places365/" + spec["filename"],
            "prototxt_sha256": spec["prototxt_sha256"], "network_code_revision": PLACES_REVISION,
            "mean_sha256": PLACES_MEAN_SHA256, "mean_bgr": PLACES_MEAN_BGR,
            "network_credit": "Bolei Zhou et al., MIT Places365; pretrained weights CC BY",
        })
        (destination / "inventory.json").write_text(inventory)


if __name__ == "__main__":
    layout(Path("/opt/deepdream-model"), Path("/opt/models/deepdream"))
