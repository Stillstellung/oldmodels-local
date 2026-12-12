import { assertValid, checkRunRequest } from '../../packages/contracts/validate.mjs';
import { JobError } from '../jobs/store.mjs';
import { verifySd14Png } from '../providers/sd14-output.mjs';
import { isDeepDreamUpload } from './deepdream-admission.mjs';
import models from '../../config/models.json' with {type:'json'};
export const TEXTURE_POLICY = 'private-texture-upload-v1';
export const textureModels = ['efros-leung','image-quilting'].map(id => assertValid('model', {
  ...models.find(model => model.model_id === id), availability:'runnable', availability_reason:null,
  accession_id:id === 'efros-leung' ? 'efros-leung-1999' : 'image-quilting-2001',
  runtime_id:'texture-numpy-cpu-v1', fidelity:'reconstruction',
  presets:[{preset_id:`${id}-128-v1`,label:'128px texture',credit_cost:1,
    parameters:{model_id:id,width:128,height:128,image_count:1}}],
}));
export function assertTextureRequest(request) {
  const model=textureModels.find(model => model.model_id === request.model_id);
  if(!model) throw new JobError('model_unavailable');
  const checked=checkRunRequest(request,model);
  if(!checked.valid) throw new JobError(checked.code);
  const expected=model.presets[0].parameters;
  if(Object.keys(request.parameters).length!==Object.keys(expected).length || !Object.entries(expected).every(([key,value])=>request.parameters[key]===value) ||
    !isDeepDreamUpload(request.input.source_image_id) || !/^[a-f0-9]{64}$/.test(request.input.source_image_sha256??'')) throw new JobError('unsupported_parameters');
  return model;
}
export function createTextureAdmission({getSource}={}) {
  return async ({request,principalId}) => {
    assertTextureRequest(request);
    if(typeof getSource!=='function') throw new JobError('policy_unavailable');
    if(!principalId) throw new JobError('not_found');
    const source=await getSource(request.input.source_image_id,principalId,request.input.source_image_sha256);
    if(!source || source.source_image_id!==request.input.source_image_id || source.sha256!==request.input.source_image_sha256 ||
      source.width!==512 || source.height!==512 || source.media_type!=='image/png' || !(source.bytes instanceof Uint8Array) ||
      source.bytes.length>1024*1024 || source.bytes.length!==source.byte_size || source.bytes[25]!==2) throw new JobError('not_found');
    try {if(verifySd14Png(source.bytes).sha256!==source.sha256) throw Error();} catch {throw new JobError('not_found');}
    return {credits:1,maxAttempts:1,maxAttemptCostMicros:100_000,timeoutSeconds:150};
  };
}
