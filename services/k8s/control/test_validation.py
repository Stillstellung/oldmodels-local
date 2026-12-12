"""The spawn validator is the security boundary; these are its guardrails."""
import base64, hashlib, sys, time, unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))

import registry
from validation import Rejected, check_prompt, fixed_parameters, valid_id, validate_spawn

NOW = 1_800_000_000.0
PROFILE = "kubernetes-ampere"


def body(**overrides):
    base = {"seed": 42, "deadline_at": NOW + 60, "run_id": "run-1", "attempt_id": "attempt-1",
            "accession_id": "dcgan-lsun-bedroom-64", "runtime_id": "dcgan-pytorch-cpu-v1",
            "preset_id": "dcgan-bedroom-64-v1",
            "parameters": {"model_id": "dcgan", "width": 64, "height": 64, "image_count": 1},
            "input": {"kind": "latent"}}
    base.update(overrides)
    return base


class Comparator(unittest.TestCase):
    def test_type_strictness_matches_the_original(self):
        self.assertTrue(fixed_parameters({"a": 1}, {"a": 1}))
        self.assertTrue(fixed_parameters({"a": 1.0}, {"a": 1}), "int/float interchange is allowed")
        self.assertFalse(fixed_parameters({"a": True}, {"a": 1}), "bool must not satisfy a numeric pin")
        self.assertFalse(fixed_parameters({"a": "1"}, {"a": 1}))
        self.assertFalse(fixed_parameters({"a": 1, "b": 2}, {"a": 1}), "extra keys rejected")
        self.assertFalse(fixed_parameters({}, {"a": 1}), "missing keys rejected")
        self.assertFalse(fixed_parameters("nope", {"a": 1}))

    def test_identity_pattern(self):
        for good in ("run-1", "a", "a.b_c-d", "0" * 96):
            self.assertTrue(valid_id(good), good)
        for bad in ("", "-lead", "UPPER", "a" * 97, "sp ace", None, 5, "a/b"):
            self.assertFalse(valid_id(bad), repr(bad))

    def test_prompt_policy(self):
        self.assertTrue(check_prompt("a red chair"))
        self.assertFalse(check_prompt(""))
        self.assertFalse(check_prompt("   "))
        self.assertFalse(check_prompt("x" * 501))
        self.assertFalse(check_prompt("nsfw please"))
        self.assertFalse(check_prompt(None))


class SpawnGuards(unittest.TestCase):
    def accept(self, **o):
        return validate_spawn(body(**o), registry.spec_for("dcgan"), PROFILE, NOW)

    def reject(self, **o):
        with self.assertRaises(Rejected):
            validate_spawn(body(**o), registry.spec_for("dcgan"), PROFILE, NOW)

    def test_a_correct_request_is_accepted(self):
        accepted = self.accept()
        self.assertEqual(accepted["seed"], 42)
        self.assertEqual(accepted["attempt_id"], "attempt-1")
        self.assertNotIn("prompt", accepted)

    def test_seed_and_deadline_bounds(self):
        self.reject(seed=-1)
        self.reject(seed=4294967296)
        self.reject(seed=True)
        self.reject(seed="42")
        self.reject(deadline_at=NOW - 1)
        self.reject(deadline_at=NOW)
        self.reject(deadline_at=NOW + 121, )   # dcgan's per-model cap is 120s
        self.reject(deadline_at=NOW + 10_000)
        self.reject(deadline_at="soon")

    def test_the_accession_triple_is_exact(self):
        self.reject(accession_id="something-else")
        self.reject(runtime_id="dcgan-pytorch-cpu-v9")
        self.reject(preset_id="dcgan-bedroom-64-v9")
        # A T4 runtime id must not be accepted while serving the ampere profile.
        self.reject(runtime_id="sd14-compvis-plms-t4-v1")

    def test_parameters_and_input_are_exact(self):
        self.reject(parameters={"model_id": "dcgan", "width": 128, "height": 64, "image_count": 1})
        self.reject(parameters={"model_id": "dcgan", "width": 64, "height": 64})
        self.reject(input={"kind": "text", "prompt": "hi"})
        self.reject(input={"kind": "latent", "extra": 1})

    def test_identity_must_be_well_formed(self):
        self.reject(run_id="../escape")
        self.reject(attempt_id="Attempt-1")


class Sd14(unittest.TestCase):
    def spec(self):
        return registry.spec_for("sd-1-4")

    def body(self, **o):
        base = {"seed": 42, "deadline_at": NOW + 300, "run_id": "r", "attempt_id": "a",
                "accession_id": "sd14-original-fe4efff1",
                "runtime_id": "sd14-compvis-plms-ampere-v1", "preset_id": "sd14-plms-50",
                "parameters": {"model_id": "sd-1-4", "width": 512, "height": 512,
                               "image_count": 1, "steps": 50, "guidance_scale": 7.5,
                               "sampler": "plms"},
                "prompt": "a red chair in an empty room",
                "input": {"kind": "text", "prompt": "a red chair in an empty room"}}
        base.update(o)
        return base

    def test_prompt_bearing_request_is_accepted_and_normalized(self):
        accepted = validate_spawn(self.body(), self.spec(), PROFILE, NOW)
        self.assertEqual(accepted["prompt"], "a red chair in an empty room")

    def test_validation_absent_upstream_is_enforced_here(self):
        # modal_service.py checks only the prompt for sd-1-4; these all pass there.
        for override in ({"accession_id": "wrong"},
                         {"parameters": {"model_id": "sd-1-4", "width": 1024, "height": 1024,
                                         "image_count": 1, "steps": 50, "guidance_scale": 7.5,
                                         "sampler": "plms"}},
                         {"input": {"kind": "latent"}},
                         {"preset_id": "made-up"}):
            with self.assertRaises(Rejected, msg=override):
                validate_spawn(self.body(**override), self.spec(), PROFILE, NOW)

    def test_prompt_must_match_the_input_object_and_pass_policy(self):
        with self.assertRaises(Rejected):
            validate_spawn(self.body(prompt="different"), self.spec(), PROFILE, NOW)
        with self.assertRaises(Rejected):
            validate_spawn(self.body(prompt="nsfw", input={"kind": "text", "prompt": "nsfw"}),
                           self.spec(), PROFILE, NOW)

    def test_profile_mismatch_is_rejected(self):
        with self.assertRaises(Rejected):
            validate_spawn(self.body(), self.spec(), "modal-t4", NOW)


class SourceImage(unittest.TestCase):
    def test_uploaded_source_must_hash_correctly(self):
        png = b"\x89PNG\r\n\x1a\n" + b"payload"
        digest = hashlib.sha256(png).hexdigest()
        upload = "upload-" + "0" * 8 + "-" + "0" * 4 + "-" + "0" * 4 + "-" + "0" * 4 + "-" + "0" * 12
        spec = registry.spec_for("efros-leung")
        good = {"seed": 1, "deadline_at": NOW + 60, "run_id": "r", "attempt_id": "a",
                "accession_id": "efros-leung-1999", "runtime_id": "texture-numpy-cpu-v1",
                "preset_id": "efros-leung-128-v1",
                "parameters": {"model_id": "efros-leung", "width": 128, "height": 128, "image_count": 1},
                "input": {"kind": "image", "source_image_id": upload, "source_image_sha256": digest},
                "source_image_base64": base64.b64encode(png).decode()}
        accepted = validate_spawn(good, spec, PROFILE, NOW)
        self.assertEqual(accepted["source_png"], png)

        wrong_hash = dict(good, input=dict(good["input"], source_image_sha256="0" * 64))
        with self.assertRaises(Rejected):
            validate_spawn(wrong_hash, spec, PROFILE, NOW)
        bad_id = dict(good, input=dict(good["input"], source_image_id="upload-not-a-uuid"))
        with self.assertRaises(Rejected):
            validate_spawn(bad_id, spec, PROFILE, NOW)
        with self.assertRaises(Rejected):
            validate_spawn(dict(good, source_image_base64="!!!not base64!!!"), spec, PROFILE, NOW)



class FixedSourceTests(unittest.TestCase):
    """DeepDream addresses its two exhibit images by id; the container holds the
    bytes, so none are sent and the digest is optional."""

    def request(self, source):
        return {"contract_version": "0.1.0", "model_id": "deepdream",
                "accession_id": "deepdream-historical-networks-v2",
                "runtime_id": "deepdream-caffe-cpu-v2", "preset_id": "deepdream-l2-4x10",
                "seed": 42, "run_id": "run-" + "a" * 32, "attempt_id": "attempt-" + "b" * 32,
                "deadline_at": NOW + 60,
                "parameters": {"model_id": "deepdream", "width": 512, "height": 512,
                               "image_count": 1, "iterations_per_octave": 10, "octaves": 4},
                "input": source}

    def accept(self, source):
        return validate_spawn(self.request(source), registry.spec_for("deepdream"), PROFILE, NOW)

    def test_a_declared_exhibit_image_needs_no_bytes(self):
        accepted = self.accept({"kind": "image", "source_image_id": "deepdream-src-sky-01"})
        self.assertEqual(accepted["source_image_id"], "deepdream-src-sky-01")
        self.assertNotIn("source_png", accepted)
        with_digest = self.accept({"kind": "image", "source_image_id": "deepdream-src-foliage-01",
                                   "source_image_sha256": "0" * 64})
        self.assertEqual(with_digest["source_image_sha256"], "0" * 64)

    def test_an_undeclared_source_id_is_refused(self):
        for source_id in ("deepdream-src-nope-01", "../etc/passwd", "deepdream-src-sky-02", ""):
            with self.subTest(source_id=source_id), self.assertRaises(Rejected):
                self.accept({"kind": "image", "source_image_id": source_id})

    def test_an_exhibit_request_cannot_smuggle_bytes(self):
        body = self.request({"kind": "image", "source_image_id": "deepdream-src-sky-01"})
        body["source_image_base64"] = "AAAA"
        with self.assertRaises(Rejected):
            validate_spawn(body, registry.spec_for("deepdream"), PROFILE, NOW)



class DeepDreamControlsTests(unittest.TestCase):
    """The frontend submits the controls preset, so its parameter rules are the
    ones a real visitor exercises."""

    DEFAULTS = {"model_id": "deepdream", "width": 512, "height": 512, "image_count": 1,
                "network_id": "bvlc-googlenet", "iterations_per_octave": 10, "octaves": 4,
                "octave_scale": 1.4, "step_size": 1.5, "jitter": 32,
                "end_layer": "inception_4c/output"}

    def test_the_manifest_resolves_wherever_the_service_is_laid_out(self):
        # Resolved by walking up from this file rather than at a fixed depth: the
        # container puts registry.py two levels down and a checkout four, and
        # assuming one raised IndexError inside a request handler, which reached
        # the visitor as a timeout.
        networks = registry._deepdream_networks()
        self.assertIn("bvlc-googlenet", networks)
        self.assertEqual(len(networks), 7)
        registry.preflight("deepdream")

    def test_the_frontend_defaults_are_accepted(self):
        self.assertIsNotNone(registry._deepdream_parameters(dict(self.DEFAULTS)))
        wide = dict(self.DEFAULTS, width=1024, height=1024)
        self.assertIsNotNone(registry._deepdream_parameters(wide))

    def test_a_network_this_image_does_not_stage_is_refused(self):
        # Not a rejection of the model, but of a promise the image cannot keep.
        for network in ("imagenet-vgg19", "places365-alexnet", "bvlc-alexnet"):
            with self.subTest(network=network):
                self.assertIsNone(registry._deepdream_parameters(dict(self.DEFAULTS, network_id=network)))

    def test_out_of_range_and_unknown_controls_are_refused(self):
        for override in ({"end_layer": "conv1"}, {"iterations_per_octave": 99}, {"octaves": 9},
                         {"octave_scale": 9.0}, {"step_size": 0}, {"jitter": 999},
                         {"width": 640, "height": 640}, {"height": 1024},
                         {"network_id": "not-a-network"}):
            with self.subTest(override=override):
                self.assertIsNone(registry._deepdream_parameters(dict(self.DEFAULTS, **override)))

    def test_the_original_preset_still_takes_its_own_fixed_set(self):
        legacy = {"model_id": "deepdream", "width": 512, "height": 512, "image_count": 1,
                  "iterations_per_octave": 10, "octaves": 4}
        # For a fixed set the callable returns the expectation rather than judging
        # the request, exactly as _fixed does for every other model, so a wrong
        # value is caught by the comparison in validate_spawn one layer up.
        self.assertEqual(registry._deepdream_parameters(legacy), legacy)
        body = {"contract_version": "0.1.0", "model_id": "deepdream",
                "accession_id": "deepdream-historical-networks-v2",
                "runtime_id": "deepdream-caffe-cpu-v2", "preset_id": "deepdream-l2-4x10",
                "seed": 42, "run_id": "run-" + "a" * 32, "attempt_id": "attempt-" + "b" * 32,
                "deadline_at": NOW + 60, "parameters": dict(legacy, octaves=9),
                "input": {"kind": "image", "source_image_id": "deepdream-src-sky-01"}}
        with self.assertRaises(Rejected):
            validate_spawn(body, registry.spec_for("deepdream"), PROFILE, NOW)



class Pix2pixTests(unittest.TestCase):
    """Four presets over two checkpoint families. The facade translator accepts
    the built-in label image; the edge translators need a drawing."""

    FACADE = "facades-label2photo-256-eval-v1"
    EDGES = ("edges2cats-256-v1", "edges2shoes-256-v1", "edges2handbags-256-v1")
    FACADE_PARAMS = {"model_id": "pix2pix", "width": 256, "height": 256, "image_count": 1,
                     "direction": "BtoA", "eval_mode": True}
    EDGE_PARAMS = {"model_id": "pix2pix", "width": 256, "height": 256, "image_count": 1,
                   "direction": "AtoB"}

    def body(self, preset, parameters, source, **extra):
        return {"contract_version": "0.1.0", "model_id": "pix2pix",
                "accession_id": "pix2pix-historical-modes-v2", "runtime_id": "pix2pix-cpu-modes-v2",
                "preset_id": preset, "seed": 0, "run_id": "run-" + "a" * 32,
                "attempt_id": "attempt-" + "b" * 32, "deadline_at": NOW + 60,
                "parameters": parameters, "input": source, **extra}

    def accept(self, *args, **kwargs):
        return validate_spawn(self.body(*args, **kwargs), registry.spec_for("pix2pix"), PROFILE, NOW)

    def upload(self, png):
        digest = hashlib.sha256(png).hexdigest()
        return ({"kind": "image", "source_image_id": "upload-" + "0" * 8 + "-0000-4000-8000-" + "0" * 12,
                 "source_image_sha256": digest}, base64.b64encode(png).decode())

    def test_the_facade_preset_takes_the_built_in_label_image_without_bytes(self):
        accepted = self.accept(self.FACADE, self.FACADE_PARAMS,
                               {"kind": "image", "source_image_id": "pix2pix-facades-testb-1"})
        self.assertNotIn("source_png", accepted)
        self.assertEqual(accepted["preset_id"], self.FACADE)

    def test_each_edge_preset_takes_a_drawing(self):
        source, encoded = self.upload(b"\x89PNG\r\n\x1a\n" + b"drawing bytes")
        for preset in self.EDGES:
            with self.subTest(preset=preset):
                accepted = self.accept(preset, self.EDGE_PARAMS, source, source_image_base64=encoded)
                self.assertIn("source_png", accepted)
                self.assertEqual(accepted["preset_id"], preset)

    def test_only_the_two_known_parameter_shapes_are_accepted(self):
        source, encoded = self.upload(b"png")
        # What this layer owns is the shape: any value outside the two published
        # sets is refused, so nothing unvalidated reaches the worker.
        for override in ({"width": 512, "height": 512}, {"direction": "sideways"},
                         {"image_count": 2}, {"model_id": "dcgan"}):
            with self.subTest(override=override), self.assertRaises(Rejected):
                self.accept(self.EDGES[0], dict(self.EDGE_PARAMS, **override), source,
                            source_image_base64=encoded)
        for extra in ({"eval_mode": False}, {"netG": "unet_256"}):
            with self.subTest(extra=extra), self.assertRaises(Rejected):
                self.accept(self.EDGES[0], dict(self.EDGE_PARAMS, **extra), source,
                            source_image_base64=encoded)

    def test_preset_must_match_its_own_parameters(self):
        with self.assertRaises(Rejected):
            self.accept(self.FACADE, self.EDGE_PARAMS,
                        {"kind": "image", "source_image_id": "pix2pix-facades-testb-1"})

    def test_an_unknown_preset_or_source_is_refused(self):
        with self.assertRaises(Rejected):
            self.accept("edges2dogs-256-v1", self.EDGE_PARAMS,
                        {"kind": "image", "source_image_id": "pix2pix-facades-testb-1"})
        with self.assertRaises(Rejected):
            self.accept(self.FACADE, self.FACADE_PARAMS,
                        {"kind": "image", "source_image_id": "pix2pix-facades-testb-99"})



class BigganTests(unittest.TestCase):
    """Caller-chosen class and truncation, optionally blending a second and
    third class. The bounds are what stops an out-of-range class reaching a
    1000-way embedding lookup."""

    BASE = {"model_id": "biggan", "width": 512, "height": 512, "image_count": 1,
            "class_id": 207, "truncation": 0.4}

    def test_the_three_permitted_shapes_are_accepted(self):
        blend = dict(self.BASE, secondary_class_id=340, class_mix=0.5)
        triple = dict(blend, tertiary_class_id=973, tertiary_class_mix=0.25)
        for parameters in (self.BASE, blend, triple):
            with self.subTest(keys=sorted(parameters)):
                self.assertEqual(registry._biggan_parameters(parameters), parameters)

    def test_out_of_range_classes_and_truncations_are_refused(self):
        for override in ({"class_id": 1000}, {"class_id": -1}, {"class_id": 1.5},
                         {"truncation": 0}, {"truncation": 1.5}, {"truncation": "0.4"},
                         {"class_id": True}):
            with self.subTest(override=override):
                self.assertIsNone(registry._biggan_parameters(dict(self.BASE, **override)))

    def test_a_partial_blend_is_refused(self):
        # A secondary class without its mix, or a mix without its class, would
        # leave the worker to invent the missing half.
        self.assertIsNone(registry._biggan_parameters(dict(self.BASE, secondary_class_id=340)))
        self.assertIsNone(registry._biggan_parameters(dict(self.BASE, class_mix=0.5)))
        self.assertIsNone(registry._biggan_parameters(
            dict(self.BASE, secondary_class_id=340, class_mix=0.5, tertiary_class_id=973)))


if __name__ == "__main__":
    unittest.main(verbosity=2)
