import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';
import models from '../../config/models.json' with {type:'json'};
export const EARLY_NEURAL_POLICY='digit-generation-v1';
export const earlyNeuralModels=['draw','original-vae'].map(id=>assertValid('model',{
 ...models.find(model=>model.model_id===id),availability:'runnable',availability_reason:null,
 accession_id:id==='draw'?'draw-ericjang-2016':'vae-kingma-2014',
 runtime_id:id==='draw'?'draw-numpy-cpu-v1':'vae-numpy-cpu-v1',fidelity:'reconstruction',
 presets:[{preset_id:`${id}-mnist-28-v1`,label:'MNIST digits · 28px',credit_cost:1,
 parameters:{model_id:id,width:28,height:28,image_count:1}}],
}));
export function assertEarlyNeuralRequest(request) {
 const model=earlyNeuralModels.find(model=>model.model_id===request.model_id);
 if(!model) throw new JobError('model_unavailable');
 const checked=checkRunRequest(request,model);
 if(!checked.valid) throw new JobError(checked.code);
 const expected=model.presets[0].parameters;
 if(Object.keys(request.parameters).length!==Object.keys(expected).length || !Object.entries(expected).every(([k,v])=>request.parameters[k]===v) ||
 Object.keys(request.input).length!==1 || request.input.kind!=='latent') throw new JobError('unsupported_parameters');
}
export function createEarlyNeuralAdmission() {
 return async ({request})=>{assertEarlyNeuralRequest(request);return{credits:1,maxAttempts:1,maxAttemptCostMicros:100_000,timeoutSeconds:120};};
}
