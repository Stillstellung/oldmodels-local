"""Pack the locked DRAW decoder for in-browser inference, without TensorFlow."""
import argparse
import hashlib
import io
from pathlib import Path

import numpy as np

from runtime import SHAPES, WEIGHTS_SHA256


def export(checkpoint, destination):
    data = checkpoint.read_bytes()
    if hashlib.sha256(data).hexdigest() != WEIGHTS_SHA256:
        raise ValueError("DRAW decoder checksum mismatch")
    with np.load(io.BytesIO(data), allow_pickle=False) as arrays:
        # Keep runtime.SHAPES order, with each [input, output] matrix followed by its bias.
        packed = b"".join(arrays[name].astype("<f4", copy=False).tobytes() for name in SHAPES)
    destination.write_bytes(packed)
    print(hashlib.sha256(packed).hexdigest(), destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    export(args.checkpoint, args.destination)
