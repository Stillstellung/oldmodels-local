"""Task-local errors for the G39 Mini serving package."""


class DeadlineError(TimeoutError):
    """Raised when deadline_at is already past before/during/after native work."""


class ArtifactError(RuntimeError):
    """Missing, corrupt, hash-mismatched, or disallowed model artifact."""


class ModelIdError(ValueError):
    """Rejected Mega/Craiyon or non-allowlisted model identity."""


class RequestValidationError(ValueError):
    """Malformed request fields (seed/count/ids/prompt/unknown keys)."""


class SupervisedTimeoutError(DeadlineError):
    """Native JAX subprocess killed by hard deadline supervisor."""


class JobBindingError(ValueError):
    """Receipt does not match expected job (run/attempt/prompt/seed/pins)."""


class GpuConfigError(RuntimeError):
    """Serving path requires explicit GPU platform; CPU fallback refused."""


class OutputReviewError(RuntimeError):
    """External review absent, rejected, timed out, or hash-mismatched."""

