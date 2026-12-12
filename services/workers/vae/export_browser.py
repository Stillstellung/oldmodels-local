"""Export the verified Kingma MNIST decoder as contiguous little-endian float32."""
import argparse
import hashlib
from pathlib import Path
import time

from runtime import load_weights


def export(checkpoint, destination):
    weights = load_weights(checkpoint, time.time() + 60)
    # Row-major matrices, followed by their biases, in forward-pass order.
    order = ("w0", "b0", "w1", "b1", "out_w", "out_b")
    data = b"".join(weights[name].astype("<f4", copy=False).tobytes() for name in order)
    destination.write_bytes(data)
    print(hashlib.sha256(data).hexdigest(), destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    export(args.checkpoint, args.destination)
