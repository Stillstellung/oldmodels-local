import {assertValid,checkRunRequest} from '../../packages/contracts/validate.mjs';
import {JobError} from '../jobs/store.mjs';
import models from '../../config/models.json' with {type:'json'};
import profiles from '../../config/museum-runtime.json' with {type:'json'};
export const MUSEUM_POLICY='museum-native-v1';
export const museumModels=Object.entries(profiles).map(([id,p])=>assertValid('model',{
 ...models.find(m=>m.model_id===id),availability:'runnable',availability_reason:null,
 accession_id:p.accession_id,runtime_id:p.runtime_id,fidelity:'reconstruction',
 prompt_limits:{max_characters:300,max_tokens:40,tokenizer_id:'museum-caption-words-v1',truncation:'reject'},
 presets:[{preset_id:p.preset_id,label:`COCO · ${p.side}px`,credit_cost:1,parameters:p.parameters}],
}));
export function assertMuseumRequest(request){
 const model=museumModels.find(m=>m.model_id===request.model_id);if(!model)throw new JobError('model_unavailable');
 const checked=checkRunRequest(request,model);if(!checked.valid)throw new JobError(checked.code);
 const expected=profiles[request.model_id].parameters;
 if(Object.keys(request.parameters).length!==Object.keys(expected).length||!Object.entries(expected).every(([k,v])=>request.parameters[k]===v)||
 Object.keys(request.input).length!==2||request.input.kind!=='text'||!request.input.prompt.trim())throw new JobError('unsupported_parameters');
 if(request.input.prompt.length>300||request.input.prompt.trim().split(/\s+/).length>40)throw new JobError('prompt_too_long');
}
export function createMuseumAdmission(){return async({request})=>{assertMuseumRequest(request);return{credits:1,maxAttempts:1,maxAttemptCostMicros:100_000,timeoutSeconds:180};};}
