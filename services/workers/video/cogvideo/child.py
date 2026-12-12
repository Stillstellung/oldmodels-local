"""Run the original pipeline in a disposable process with local artifacts only."""
import os
import json
import time
import importlib.metadata
from pathlib import Path
import runpy
import sys


def main():
    source = Path('/opt/cogvideo/source')
    sys.path.insert(0, str(source))
    os.chdir(source)
    from icetk import icetk
    archive = Path(os.environ.get('SAT_HOME', '/archive'))
    icetk.configure(path=str(archive/'icetk'))
    import icetk.utils
    def existing_tokenizer(path):
        if not Path(path).is_file():
            raise RuntimeError('Preserved CogVideo tokenizer is missing')
        return False
    icetk.utils.auto_create = existing_tokenizer
    import icetk.ice_tokenizer
    icetk.ice_tokenizer.auto_create = existing_tokenizer
    import SwissArmyTransformer.resources.download as resources
    def existing_model(name, *, path=None, url=None):
        if name not in {'cogvideo-stage1','cogvideo-stage2','cogview2-dsr'}:
            raise ValueError('Unexpected CogVideo dependency')
        target = archive/name
        if not target.is_dir():
            raise RuntimeError('Preserved CogVideo model is missing')
        return str(target)
    resources.auto_create = existing_model
    import SwissArmyTransformer.resources as resource_package
    resource_package.auto_create = existing_model
    import SwissArmyTransformer.model.base_model as base_model
    base_model.auto_create = existing_model
    # Token count, not character count, controls the original64-position prompt layout.
    from icetk import icetk
    prompt = Path(sys.argv[sys.argv.index('--input-source')+1]).read_text().strip()
    if len(icetk.encode(prompt+' 视频 高清摄影')) > 54:
        raise ValueError('Prompt exceeds original CogVideo token window')
    import torch
    torch.cuda.reset_peak_memory_stats()
    started = time.monotonic()
    try:
        runpy.run_path(str(source/'cogvideo_pipeline.py'), run_name='__main__')
    finally:
        report = {'torch':str(torch.__version__), 'cuda':torch.version.cuda,
                  'accelerator':torch.cuda.get_device_name(),
                  'peak_cuda_allocated_bytes':torch.cuda.max_memory_allocated(),
                  'peak_cuda_reserved_bytes':torch.cuda.max_memory_reserved(),
                  'legacy_process_seconds':time.monotonic()-started,
                  'dependencies':{d.metadata['Name']:d.version for d in importlib.metadata.distributions()}}
        Path(os.environ['COGVIDEO_RECEIPT_PATH']).write_text(json.dumps(report,indent=2)+'\n')
        print('COGVIDEO_PROCESS_METRICS '+json.dumps({k:v for k,v in report.items() if k!='dependencies'}), flush=True)


if __name__ == '__main__':
    main()
