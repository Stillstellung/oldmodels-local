"""Import shims for dalle-mini on reconstructed pins (documented deviations).

Same surface as G37: dalle-mini==0.1.1 on jax==0.4.30 + transformers==4.25.1 +
flax==0.8.5 requires import-only aliases before loading dalle_mini / vqgan_jax:

1) jnp.DeviceArray -> jnp.ndarray
2) FlaxSampleOutput re-export on transformers.generation_flax_utils
3) jax.experimental.PartitionSpec -> jax.sharding.PartitionSpec

No weight bytes or sampling math changes — import surface only.
"""

from __future__ import annotations

_APPLIED: list[str] = []


def apply_jax_device_array_shim() -> str:
    import jax.numpy as jnp

    if hasattr(jnp, "DeviceArray"):
        return "noop: jnp.DeviceArray present"
    jnp.DeviceArray = jnp.ndarray  # type: ignore[attr-defined]
    return "patched: jnp.DeviceArray -> jnp.ndarray"


def apply_jax_partition_spec_shim() -> str:
    import jax.experimental as jexp

    if hasattr(jexp, "PartitionSpec"):
        return "noop: jax.experimental.PartitionSpec present"
    from jax.sharding import PartitionSpec

    jexp.PartitionSpec = PartitionSpec  # type: ignore[attr-defined]
    return "patched: jax.experimental.PartitionSpec -> jax.sharding.PartitionSpec"


def apply_transformers_flax_sample_shim() -> str:
    import transformers.generation_flax_utils as gfu

    if hasattr(gfu, "FlaxSampleOutput"):
        return "noop: FlaxSampleOutput already present on generation_flax_utils"
    from transformers.generation.flax_utils import FlaxSampleOutput

    gfu.FlaxSampleOutput = FlaxSampleOutput
    return "patched: FlaxSampleOutput re-exported onto transformers.generation_flax_utils"


def apply_all() -> list[str]:
    global _APPLIED
    if _APPLIED:
        return list(_APPLIED)
    notes = [
        apply_jax_device_array_shim(),
        apply_jax_partition_spec_shim(),
        apply_transformers_flax_sample_shim(),
    ]
    _APPLIED = notes
    return notes


def import_dalle_mini():
    notes = apply_all()
    from dalle_mini import DalleBart, DalleBartProcessor
    # The original normalizer has a mutable Hub lookup. Route only that exact
    # request to the independently verified author asset; normalization is intact.
    from word_stage import verify, PATH, NAME
    verify()
    import dalle_mini.model.text as text_module
    def pinned_word_download(repo_id, filename=None, **kwargs):
        if repo_id != 'dalle-mini/dalle-mini' or filename != NAME:
            raise RuntimeError('Unapproved Mini normalization asset lookup')
        return str(PATH)
    text_module.hf_hub_download = pinned_word_download
    notes.append('original word-frequency lookup routed to verified immutable local asset')

    return DalleBart, DalleBartProcessor, notes


def import_vqgan():
    apply_all()
    from vqgan_jax.modeling_flax_vqgan import VQModel

    return VQModel
