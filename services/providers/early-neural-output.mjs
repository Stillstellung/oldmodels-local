import { JobError } from '../jobs/store.mjs';
import { assertEarlyNeuralRequest, EARLY_NEURAL_POLICY } from '../http/early-neural-admission.mjs';
import { verifyModelPng } from './sd14-output.mjs';
import pins from '../../config/early-neural-runtimes.json' with {type:'json'};
export function verifyEarlyNeuralCompletion(job,value) {
 assertEarlyNeuralRequest(job.request);
 const fail=()=>{throw new JobError('worker_failed');};
 if(job.output_prefix!==`runs/${job.run_id}/attempts/${job.attempt_id}/` || !Array.isArray(value) || value.length!==2) fail();
 const [bytes,receipt]=value,request=job.request,pin=pins[request.model_id];
 if(!pin || !receipt || receipt.model_id!==request.model_id || receipt.run_id!==job.run_id || receipt.attempt_id!==job.attempt_id ||
 receipt.preset_id!==request.preset_id || receipt.seed!==request.seed || receipt.fidelity!=='reconstruction' || receipt.measurement_kind!=='measured' ||
 receipt.policy_allowed!==true || receipt.policy_version!==EARLY_NEURAL_POLICY || receipt.source_checkpoint_sha256!==pin.source_checkpoint_sha256 ||
 receipt.weights_sha256!==pin.weights_sha256 || receipt.runtime_sha256!==pin.runtime_sha256 || receipt.device!=='CPU' || receipt.precision!=='float32' ||
 !/^im-[A-Za-z0-9_-]{1,200}$/.test(receipt.modal_image_id??'') || receipt.versions?.numpy!=='2.0.2' || receipt.versions?.pillow!=='11.3.0') fail();
 if(!receipt.parameters || Object.keys(receipt.parameters).length!==Object.keys(request.parameters).length || !Object.entries(request.parameters).every(([k,v])=>receipt.parameters[k]===v)) fail();
 for(const key of ['load_seconds','inference_seconds','total_function_seconds']) if(!Number.isFinite(receipt[key]) || receipt[key]<0 || receipt[key]>120) fail();
 if(receipt.total_function_seconds+0.01<receipt.load_seconds+receipt.inference_seconds) fail();
 const image=verifyModelPng(bytes,{width:28,height:28});
 if(receipt.output_sha256!==image.sha256 || receipt.output_bytes!==image.byte_size) fail();
 return {...image,receipt};
}
