"""Private child: exact service request or load-only probe. No cloud imports."""
import argparse
import json
import os
from pathlib import Path
import sys
import time
from datetime import datetime, timezone
import runtime


def load_probe():
    import torch
    torch.set_num_threads(2)
    paths=runtime.require_artifacts()
    lock=runtime.load_lock()
    measured=runtime.verify_source_pins(paths,lock)
    for key,section,digestkey in [('yaml','vqgan_imagenet_f16_16384','sha256_yaml_local'),('ckpt','vqgan_imagenet_f16_16384','sha256_ckpt_local'),('clip_pt','clip_vit_b_32','sha256')]:
        measured[key]=runtime.verify_artifact_bytes(paths[key],stage_root=paths['stage_root'],integrity_path=paths['integrity'],expected_publisher_sha=None,expected_local_sha=lock['weights'][section][digestkey],label=key)
    for key in ('vqgan_clip','clip_code','taming'): sys.path.insert(0,str(paths[key]))
    runtime.ensure_torch_six()
    import clip
    from omegaconf import OmegaConf
    from taming.models.vqgan import VQModel
    import kornia.augmentation as K
    config=OmegaConf.load(paths['yaml'])
    config.model.params.lossconfig=OmegaConf.create({'target':'torch.nn.Identity','params':{}})
    with runtime.block_network(),runtime.torch_load_trusted():
        model=VQModel(**config.model.params).eval().requires_grad_(False)
        model.init_from_ckpt(str(paths['ckpt']))
        del model.loss
        perceptor=clip.load(str(paths['clip_pt']),device='cpu',jit=False)[0].eval()
        K.RandomAffine(degrees=15,translate=.1,shear=5,p=.7,padding_mode='zeros',keepdim=True)
        clip.tokenize('A blue ceramic teapot')
    import platform
    return {'kind':'load-only-cpu-probe','generation':False,'iterations':0,'cuda':torch.cuda.is_available(),'python':platform.python_version(),'torch':str(torch.__version__),'versions':{k:runtime._pkg_version(k) for k in ('torchvision','numpy','kornia','omegaconf','Pillow','pytorch-lightning','diffusers','transformers')},'hashes':measured,'vqgan_parameter_count':sum(p.numel() for p in model.parameters()),'clip_parameter_count':sum(p.numel() for p in perceptor.parameters())}


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--request');parser.add_argument('--output',required=True);parser.add_argument('--probe',action='store_true');args=parser.parse_args()
    if args.probe:
        try:
            value=load_probe()
        except Exception as exc:
            import traceback
            frame=traceback.extract_tb(exc.__traceback__)[-1]
            value={'probe_failed':True,'error_type':type(exc).__name__,'module':getattr(exc,'name',None),'file':Path(frame.filename).name,'line':frame.lineno}
            Path(args.output).write_text(json.dumps(value)+'\n')
            raise SystemExit(2)
        Path(args.output).write_text(json.dumps(value,indent=2)+'\n')
    else:
        import torch
        torch.set_num_threads(2)
        runtime.run(json.loads(Path(args.request).read_text()),args.output)
