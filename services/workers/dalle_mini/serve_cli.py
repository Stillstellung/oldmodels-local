"""Native Mini subprocess entry; no credentials, network or publication."""
import importlib.metadata
import json
from pathlib import Path
import socket
import sys

original_connect = socket.socket.connect
def offline_connect(sock, address):
    if sock.family in (socket.AF_INET, socket.AF_INET6): raise RuntimeError('Mini network disabled')
    return original_connect(sock, address)
socket.socket.connect = offline_connect

if __name__ == '__main__':
    from constants import MODEL_ID
    from runtime import run
    from receipt_verify import verify_receipt_against_job
    request = json.loads(Path(sys.argv[1]).read_text())
    if request['image_count'] != 1 or request['model_id'] != MODEL_ID: raise ValueError('Original Mini one-image preset required')
    output = Path(sys.argv[2])
    result = run(request, output, stage_dir='/opt/models/dalle-mini', use_supervised_native=False,
                 require_gpu=True, jax_platforms='cuda,cpu', production=True)
    receipt = json.loads(Path(result['receipt']).read_text())
    verify_receipt_against_job(receipt, expected_run_id=request['run_id'], expected_attempt_id=request['attempt_id'],
                              expected_prompt=request['prompt'], expected_seed=request['seed'], expected_image_count=1,
                              image_paths=[Path(result['images'][0])], expected_model_id=MODEL_ID)
    from tokenizer import validate_prompt
    prompt_attestation = validate_prompt(request['prompt'])
    receipt.update({key:value for key,value in prompt_attestation.items() if key != 'normalized_prompt'})
    import jax
    receipt['gpu'] = str(jax.devices()[0].device_kind)
    receipt['installed_distributions'] = {dist.metadata['Name']: dist.version for dist in importlib.metadata.distributions()}
    from word_stage import verify as verify_word_asset
    receipt['word_frequency_asset'] = verify_word_asset()
    receipt['code_lock'] = json.loads(Path(__file__).with_name('code-lock.json').read_text())
    Path(result['receipt']).write_text(json.dumps(receipt, indent=2) + '\n')
