"""Offline checks for the local installer. No model files, engine or GPU required."""
from pathlib import Path
import hashlib
import re
import sys
from tempfile import TemporaryDirectory
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools/local"))
from assets import IMAGES, MEDIA, files_for, transfer
from local_compose import SPECS, TEMPLATES, stack, templates_for


def compose(models):
    keys = dict.fromkeys(("session", "service", "database", "dispatch"), "fixture")
    return stack(Path("/local/oldmodels"), models, 4338, keys)["services"]


class LocalInstaller(unittest.TestCase):
    def test_registration_and_pins(self):
        self.assertEqual(set(SPECS), IMAGES)
        self.assertEqual(len(IMAGES), 20)
        self.assertEqual(sum(len(spec.presets) for spec in SPECS.values()), 36)
        self.assertEqual(len(MEDIA), 8)
        seen = {}
        for model in sorted(IMAGES | MEDIA):
            entries = list(files_for(model))
            if model not in {"efros-leung", "image-quilting"}:
                self.assertTrue(entries, model)
            for f in entries:
                path = Path(f["path"])
                self.assertFalse(path.is_absolute() or ".." in path.parts)
                self.assertRegex(f["sha256"], "^[a-f0-9]{64}$")
                self.assertGreater(f.get("bytes") or f["maximum_bytes"], 0)
                self.assertEqual(seen.setdefault(path, f["sha256"]), f["sha256"])

    def test_build_targets_cover_every_model(self):
        for family in templates_for(IMAGES):
            self.assertTrue((ROOT / f"deploy/docker/worker-{family}.Dockerfile").is_file())
            self.assertTrue(TEMPLATES[family]["image"])
        targets = (ROOT / "deploy/docker/media.Dockerfile").read_text()
        for name in MEDIA - {"musicvae"}:
            self.assertRegex(targets, re.compile(" AS " + re.escape(name) + "$", re.M))

    def test_checksum_failure_does_not_publish_or_overwrite(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            src, dest = root / "src", root / "dest"
            src.mkdir()
            pin = {"path":"file", "bytes":3, "sha256":hashlib.sha256(b"abc").hexdigest()}
            for body in (b"x", b"xyz", b"abcd"):
                (src / "file").write_bytes(body)
                with self.assertRaises(ValueError):
                    transfer(pin, dest, source=src)
                self.assertEqual(list(dest.iterdir()), [])
            (src / "file").write_bytes(b"abc")
            transfer(pin, dest, source=src)
            self.assertEqual(transfer(pin, dest, verify=True), 3)
            (dest / "file").write_bytes(b"old")
            with self.assertRaises(ValueError):
                transfer(pin, dest, source=src)
            self.assertEqual((dest / "file").read_bytes(), b"old")
            (dest / "link").symlink_to(src)
            for name in ("../src/file", "link/file", "/etc/passwd"):
                with self.assertRaises(ValueError):
                    transfer(dict(pin, path=name), dest, source=src)

    def test_wait_for_tcp_and_image_control_but_not_every_media_worker(self):
        services = compose({"dcgan", "vits", "cogvideo"})
        self.assertIn("127.0.0.1", services["db"]["healthcheck"]["test"])
        self.assertEqual(services["migrate"]["depends_on"]["db"]["condition"], "service_healthy")
        self.assertIn("/healthz", services["control"]["healthcheck"]["test"][-1])
        self.assertEqual(services["web"]["depends_on"]["control"]["condition"], "service_healthy")
        self.assertEqual(set(services["queue"]["depends_on"]), {"prepare", "migrate"})
        for model in ("vits", "cogvideo"):
            self.assertIn("prepare", services["media-"+model]["depends_on"])
            self.assertIn(f"/exchange/{model}/ready", services["prepare"]["command"][2])

    def test_isolated_services_and_one_loopback_port(self):
        services = compose(IMAGES | MEDIA)
        self.assertEqual(services["web"]["ports"], ["127.0.0.1:4338:3000"])
        for name, service in services.items():
            self.assertEqual("ports" in service, name == "web")
            self.assertEqual(any("docker.sock" in m for m in service.get("volumes", [])), name == "control")
            env = service.get("environment", {})
            self.assertEqual("OLD_MODELS_DATABASE_URL" in env, name in {"queue", "migrate", "web"})
            if name.startswith("media-"):
                self.assertEqual(service["network_mode"], "none")
                self.assertEqual(service["cap_drop"], ["ALL"])
                self.assertFalse(any(k.endswith(("SECRET", "PASSWORD", "TOKEN")) for k in env))
                self.assertTrue(any(m.endswith(":/models/media:ro") for m in service["volumes"]))
                self.assertEqual(len([m for m in service["volumes"] if ":/exchange" in m]), 1)
                self.assertEqual("gpus" in service, name != "media-vits")
        self.assertNotIn("media-musicvae", services)
        self.assertNotIn("control", compose({"musicvae", "vits"}))
        self.assertEqual(compose(set())["web"]["environment"]["OLD_MODELS_GENERATION_ENABLED"], "0")


if __name__ == "__main__":
    unittest.main()
