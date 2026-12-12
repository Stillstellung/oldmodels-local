"""Process entrypoint: wire the control service from the environment and serve.

Everything configurable is a chart value, so nothing about this deployment is
compiled in. The worker Job specs in particular come from a mounted file rather
than code, which keeps images, resources and volume claims under the chart's
control instead of duplicating them here.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import app as control_app  # noqa: E402
import registry  # noqa: E402
from backend import KubernetesBackend  # noqa: E402
from kube import KubeClient  # noqa: E402


def _require(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        raise SystemExit(f"{name} is required")
    return value


def build():
    driver = os.environ.get("OLD_MODELS_JOB_DRIVER", "kubernetes")
    if driver not in ("docker", "kubernetes"):
        raise SystemExit("Unsupported job driver")
    token = _require("OLD_MODELS_MODAL_SERVICE_TOKEN")
    profile = os.environ.get("OLD_MODELS_RUNTIME_PROFILE", registry.DEFAULT_PROFILE)
    defaults = Path(__file__).with_name("docker-workers.json") if driver == "docker" else "/etc/oldmodels/workers.json"
    templates_path = Path(os.environ.get("OLD_MODELS_WORKER_TEMPLATES", defaults))
    templates = json.loads(templates_path.read_text())
    served = registry.served_models()
    experimental = registry.experimental_models()
    if experimental and profile != "kubernetes-ampere":
        raise SystemExit("An experimental GPU requires a self-hosted profile")
    if driver == "docker" and not os.environ.get("OLD_MODELS_ENABLED_MODELS"):
        raise SystemExit("Docker requires an explicit model allowlist")
    if not served:
        raise SystemExit("OLD_MODELS_ENABLED_MODELS is empty: nothing would be servable")
    missing = [model for model in served
               if registry.spec_for(model).template not in templates]
    if missing:
        # Fail at startup rather than at the first request for one model.
        raise SystemExit(f"No worker template for: {', '.join(missing)}")
    # A warm template with no token would produce a worker nothing can talk to,
    # and the symptom is an attempt that only ends at its deadline.
    if any(spec.get("warm") for spec in templates.values()):
        if len(os.environ.get("OLD_MODELS_WORKER_TOKEN", "")) < 32:
            raise SystemExit("A warm worker template needs OLD_MODELS_WORKER_TOKEN")
    for name, spec in templates.items():
        if spec.get("warm") and not (spec.get("warmCommand") or spec.get("command")):
            raise SystemExit(f"Warm template {name} declares no command")
    # Same reasoning for anything else a model's admission needs to read. A
    # missing file surfaces as a 500 on spawn, which the transport collapses into
    # a generic uncertainty and the visitor sees as a timeout two minutes later,
    # so the cost of finding it late is high and the check is one line.
    for model in served:
        try:
            registry.preflight(model)
        except Exception as failure:
            raise SystemExit(f"Model {model} cannot be served: {failure}") from failure

    # A model whose prompt this process cannot tokenize needs a validator to
    # call, or its first visitor gets a 400 the transport reports as a generic
    # error. Checked here rather than discovered then.
    validators = json.loads(os.environ.get("OLD_MODELS_PROMPT_VALIDATORS", "{}"))
    if not isinstance(validators, dict):
        raise SystemExit("OLD_MODELS_PROMPT_VALIDATORS must be a JSON object")
    unreachable = [model for model in served
                   if registry.spec_for(model).validates_prompt
                   and model not in control_app.IN_PROCESS_TOKENIZER
                   and model not in validators and driver != "docker"]
    if unreachable:
        raise SystemExit("No prompt validator configured for: " + ", ".join(unreachable))

    if driver == "docker":
        from docker_backend import DockerBackend
        backend = DockerBackend(
            templates,
            _require("OLD_MODELS_MODELS_VOLUME"), _require("OLD_MODELS_RESULTS_VOLUME"),
            results_root=os.environ.get("OLD_MODELS_RESULTS_ROOT", "/results"))
        backend.start_reaper()
    else:
        namespace = _require("OLD_MODELS_NAMESPACE")
        client = (KubeClient.from_kubeconfig(os.environ["KUBECONFIG"])
                  if os.environ.get("OLD_MODELS_USE_KUBECONFIG") == "1"
                  else KubeClient.in_cluster())
        backend = KubernetesBackend(
            client, namespace, templates,
            results_root=os.environ.get("OLD_MODELS_RESULTS_ROOT", "/results"),
            # Required, not optional: an empty identity produces a receipt the
            # verifier rejects, and it rejects it only after a full generation has
            # already been paid for.
            image_id=_require("OLD_MODELS_IMAGE_ID"),
            handoff_root=os.environ.get("OLD_MODELS_HANDOFF_ROOT", "/handoff"),
            # Only needed if a template is warm, so it is not required: an install
            # with no warm model should not fail to start over an unused secret.
            worker_token=os.environ.get("OLD_MODELS_WORKER_TOKEN", ""),
            warm_port=int(os.environ.get("OLD_MODELS_WARM_PORT", "8080")),
            warm_idle_seconds=int(os.environ.get("OLD_MODELS_WARM_IDLE_SECONDS", "300")),
            warm_max_seconds=int(os.environ.get("OLD_MODELS_WARM_MAX_SECONDS", "900")),
        )
    control_app.configure(
        backend, token, profile,
        tokenizer_dir=os.environ.get("OLD_MODELS_TOKENIZER_DIR", "/opt/tokenizer"),
        validators=validators,
        worker_token=os.environ.get("OLD_MODELS_WORKER_TOKEN", ""))
    return control_app.app


application = None


def main() -> None:
    global application
    application = build()
    import uvicorn
    # TLS terminates here: the Node transport requires https and that
    # requirement is not relaxed for in-cluster traffic.
    certificate = os.environ.get("OLD_MODELS_TLS_CERT")
    key = os.environ.get("OLD_MODELS_TLS_KEY")
    uvicorn.run(application, host="0.0.0.0", port=int(os.environ.get("PORT", "8443")),
                ssl_certfile=certificate, ssl_keyfile=key,
                access_log=False, server_header=False, date_header=False)


if __name__ == "__main__":
    main()
