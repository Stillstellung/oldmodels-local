"""CPU dependency preflight, not an inference or CUDA-kernel verification."""
import os
import sys
from unittest.mock import patch

import torch

os.chdir('/opt/cogvideo/source')
sys.path.insert(0, os.getcwd())
real_tensor = torch.tensor


def configuration_tensor(*args, **kwargs):
    # Upstream SR creates its fixed cluster-label table on CUDA during import.
    # Only this CPU build check redirects it; the deployed sampler is unchanged.
    kwargs['device'] = 'cpu'
    return real_tensor(*args, **kwargs)


with patch.object(torch, 'tensor', side_effect=configuration_tensor):
    import localAttention
    import SwissArmyTransformer
    import icetk
    import sr_pipeline
    import models.cogvideo_cache_model

print('Original CogVideo stage and super-resolution dependencies imported on CPU.')
