"""Prompt validation, including the models this process cannot tokenize itself.

The failure worth protecting against is subtle: an admission module cannot tell
a refused prompt from a broken tokenizer, because both reach it as
policy_unavailable. So an outage must be reported as one rather than quietly
becoming a rejection, and the policy itself must stay in one place rather than
being applied once per model image.

Skipped where fastapi is absent, which is every environment except the control
image; run it there with `python -m unittest test_app`.
"""
import sys, unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))

try:
    import app as control_app
    from fastapi import HTTPException
except ImportError:  # pragma: no cover - exercised by absence, not by a branch
    control_app = None

TOKEN = "s" * 48
WORKER_TOKEN = "w" * 48


@unittest.skipIf(control_app is None, "fastapi is not installed here")
class RemoteTokenizer(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.reply = {"tokenizer_revision": "cfcffb90", "token_count_including_special": 6}
        self.error = None
        control_app.configure(object(), TOKEN, "kubernetes-ampere",
                              validators={"vqgan-clip": "http://validator/validate"},
                              worker_token=WORKER_TOKEN, post=self.post)

    def post(self, url, payload, timeout):
        self.calls.append((url, payload, timeout))
        if self.error is not None:
            raise self.error
        return self.reply

    def test_the_prompt_is_tokenized_on_the_model_image_and_judged_here(self):
        answer = control_app._validate({"model_id": "vqgan-clip", "prompt": "a blue teapot"})
        self.assertEqual(answer, {"token_count_including_special": 6,
                                  "tokenizer_revision": "cfcffb90",
                                  "policy_allowed": True, "policy_version": "vqgan-beta-v1"})
        url, payload, timeout = self.calls[0]
        self.assertEqual(url, "http://validator/validate")
        self.assertEqual(payload, {"token": WORKER_TOKEN, "prompt": "a blue teapot"})
        self.assertLess(timeout, 50, "the Node client gives up at 50s")

    def test_the_policy_is_applied_here_not_on_the_model_image(self):
        # One rule, in one place, for every model. The validator is asked only
        # for a token count, so it cannot disagree about what is allowed, and
        # it is not asked again per model image.
        from validation import check_prompt
        blocked = next(p for p in ("a blue teapot", "a photo of a child", "gore and blood")
                       if not check_prompt(p))
        answer = control_app._validate({"model_id": "vqgan-clip", "prompt": blocked})
        self.assertFalse(answer["policy_allowed"], f"{blocked!r} is refused by the shared rule")
        self.assertNotIn("policy_allowed", self.reply, "the validator never returns a verdict")

    def test_the_whole_attestation_is_passed_through(self):
        # An admission module compares more than a token count. Mini's also pins
        # the normalization asset's digest and the seed its expansion ran under,
        # and dropping either reached the visitor as "checks are unavailable".
        self.reply = {"tokenizer_revision": "b37910", "token_count_including_special": 6,
                      "normalization_sha256": "26bc86", "normalization_seed": 0,
                      "normalized_prompt_sha256": "aa" * 32}
        answer = control_app._validate({"model_id": "vqgan-clip", "prompt": "a blue teapot"})
        for key, value in self.reply.items():
            self.assertEqual(answer[key], value)

    def test_a_validator_cannot_decide_what_is_allowed(self):
        # The verdict belongs to the control plane. A worker image claiming one
        # would be a model deciding its own policy.
        self.reply = {"tokenizer_revision": "cfcffb90", "token_count_including_special": 6,
                      "policy_allowed": True, "policy_version": "made-up"}
        answer = control_app._validate({"model_id": "vqgan-clip", "prompt": "a blue teapot"})
        self.assertEqual(answer["policy_version"], "vqgan-beta-v1")

    def test_an_unreachable_tokenizer_is_an_outage_not_a_refusal(self):
        self.error = OSError("connection refused")
        with self.assertRaises(HTTPException) as raised:
            control_app._validate({"model_id": "vqgan-clip", "prompt": "a blue teapot"})
        self.assertEqual(raised.exception.status_code, 503)

    def test_a_reply_that_is_not_a_tokenization_is_an_outage(self):
        for bad in ({}, {"tokenizer_revision": 5, "token_count_including_special": 6},
                    {"tokenizer_revision": "cfcffb90"}, "not a dict"):
            with self.subTest(reply=bad):
                self.reply = bad
                with self.assertRaises(HTTPException) as raised:
                    control_app._validate({"model_id": "vqgan-clip", "prompt": "a blue teapot"})
                self.assertEqual(raised.exception.status_code, 503)

    def test_a_model_with_neither_tokenizer_is_refused_rather_than_guessed(self):
        control_app.configure(object(), TOKEN, "kubernetes-ampere", validators={},
                              worker_token=WORKER_TOKEN, post=self.post)
        for model in ("vqgan-clip", "dcgan", "dalle-mini"):
            with self.subTest(model=model):
                with self.assertRaises(HTTPException) as raised:
                    control_app._validate({"model_id": model, "prompt": "a blue teapot"})
                self.assertEqual(raised.exception.status_code, 400)

    def test_an_oversized_or_empty_prompt_never_reaches_a_tokenizer(self):
        for prompt in ("", "   ", "x" * 501, 42, None):
            with self.subTest(prompt=prompt):
                with self.assertRaises(HTTPException) as raised:
                    control_app._validate({"model_id": "vqgan-clip", "prompt": prompt})
                self.assertEqual(raised.exception.status_code, 400)
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
