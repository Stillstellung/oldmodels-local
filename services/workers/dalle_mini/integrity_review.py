"""Validate original Mini output bytes without an added content classifier.

Prompt admission runs separately. This is an integrity check, not content approval.
"""
import hashlib
from pathlib import Path
import time


def review_file(image, context):
    if time.time() >= context['deadline_at']:
        raise TimeoutError('Mini integrity check deadline passed')
    original = Path(image).read_bytes()
    digest = hashlib.sha256(original).hexdigest()
    if digest != context['output_sha256'] or len(original) != context['output_bytes']:
        raise ValueError('Mini output binding mismatch')
    return {
        'policy_version': 'mini-beta-v1', 'policy_allowed': True,
        'safety_check': 'not performed; prompt admission only',
        'output_review': 'original PNG integrity only; no image content classifier',
        'review_pixels': 'original PNG retained without re-encoding',
        'safety_revision': None, 'safety_artifact_inventory': [], 'safety_versions': {},
        'safety_review_seconds': 0,
        'output_sha256': digest, 'output_bytes': len(original),
    }
