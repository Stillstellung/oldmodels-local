"""One-time CPU extraction; never imports or executes the upstream training script."""
import argparse
import hashlib
from pathlib import Path
import numpy as np

SOURCE_SHA256 = 'c8df272e79817c0308a6cd615bb205aa16c1c32f2cd93c8247f1f3ceedbd0f07'
KEYS = {'lstm_w':'decoder/LSTMCell/W_0', 'lstm_b':'decoder/LSTMCell/B',
        'attention_w':'write/w', 'attention_b':'write/b', 'patch_w':'writeW/w', 'patch_b':'writeW/b'}

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('checkpoint', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    if hashlib.sha256(args.checkpoint.read_bytes()).hexdigest() != SOURCE_SHA256:
        raise ValueError('Original checkpoint checksum mismatch')
    import tensorflow as tf
    reader = tf.train.load_checkpoint(str(args.checkpoint))
    arrays = {key: reader.get_tensor(name) for key,name in KEYS.items()}
    if any(a.dtype != np.float32 or not np.isfinite(a).all() for a in arrays.values()):
        raise ValueError('Unexpected checkpoint tensor dtype or values')
    np.savez(args.output, **arrays)
    print(hashlib.sha256(args.output.read_bytes()).hexdigest(), args.output.stat().st_size)

if __name__ == '__main__':
    main()
