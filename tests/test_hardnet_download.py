"""Exercise the SD 1.4 build step offline, without loading a checkpoint."""
import hashlib
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
PIN = "1e9a41b19f1dc93c986e91df9aaf5696d1a777ac1d67498492856a65d6f49c16"
NAME = "checkpoint_liberty_with_aug.pth"


class HardNetDownload(unittest.TestCase):
    def test_only_verified_bytes_reach_cache(self):
        dockerfile = (ROOT / "deploy/docker/worker-sd14.Dockerfile").read_text()
        step = dockerfile.split("RUN python - <<'PYEOF'\n", 1)[1].split("\nPYEOF", 1)[0]
        payload = bytes(5_345_580)
        self.assertIn(PIN, step)
        with tempfile.TemporaryDirectory() as cache, patch.dict(os.environ, TORCH_HOME=cache):
            target = Path(cache) / "hub" / "checkpoints" / NAME
            with patch("urllib.request.urlopen", return_value=io.BytesIO(payload)) as fetch:
                with self.assertRaisesRegex(SystemExit, "SHA-256 mismatch"):
                    exec(step, {})
                fetch.assert_called_once_with(
                    "https://raw.githubusercontent.com/DagnyT/hardnet/"
                    "b1e9967299e36741bcc01d27c2312e91633d8443/pretrained/train_liberty_with_aug/" + NAME,
                    timeout=120,
                )
            self.assertFalse(target.exists())

            fixture_step = step.replace(PIN, hashlib.sha256(payload).hexdigest())
            with patch("urllib.request.urlopen", return_value=io.BytesIO(payload)):
                exec(fixture_step, {})
            self.assertEqual(target.read_bytes(), payload)
            for invalid in (payload[:-1], payload + b"x"):
                with patch("urllib.request.urlopen", return_value=io.BytesIO(invalid)):
                    with self.assertRaisesRegex(SystemExit, "size"):
                        exec(fixture_step, {})
                self.assertEqual(target.read_bytes(), payload)


if __name__ == "__main__":
    unittest.main()
