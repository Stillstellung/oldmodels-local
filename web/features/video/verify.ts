import {createHash} from 'node:crypto';
import lock from '../../../config/video-artifact-lock.json' with {type:'json'};
import modelscopeLock from '../../../config/video-modelscope-lock.json' with {type:'json'};
import cogvideoLock from '../../../config/video-cogvideo-lock.json' with {type:'json'};
import {videoRequest,type VideoOutput,type VideoRequest} from './inference.ts';
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
export function verifyVideo(result:VideoOutput,parameters:VideoRequest) {
  const receipt=result?.receipt;
  const profile=parameters.model==='cogvideo'?{size:480,frames:33,fps:8,lock:cogvideoLock,revision:cogvideoLock.source.revision}:parameters.model==='modelscope'?{size:256,frames:16,fps:8,lock:modelscopeLock,revision:modelscopeLock.base.revision}:{size:512,frames:8,fps:4,lock,revision:lock.base.revision};
  if(!receipt||typeof result.mp4!=='string'||result.mp4.length>3400000||typeof result.poster!=='string'||result.poster.length>1066668)throw Error('Invalid video output.');
  const mp4=Buffer.from(result.mp4,'base64'),poster=Buffer.from(result.poster,'base64');
  if(receipt.version!==1||receipt.model!==parameters.model||receipt.width!==profile.size||receipt.height!==profile.size||receipt.frames!==profile.frames||receipt.fps!==profile.fps||receipt.duration_seconds!==profile.frames/profile.fps||receipt.codec!=='h264'||receipt.pixel_format!=='yuv420p'||receipt.silent!==true||(parameters.model==='cogvideo'?receipt.source_revision:receipt.base_revision)!==profile.revision||receipt.artifact_lock_sha256!==hash(Buffer.from(JSON.stringify(profile.lock,null,2)+'\n')))throw Error('Invalid video profile.');
  const returned=videoRequest(receipt.parameters);
  if(Object.keys(parameters).some(k=>parameters[k as keyof VideoRequest]!==returned[k as keyof VideoRequest]))throw Error('Video parameters changed.');
  if(mp4.length<32||mp4.toString('ascii',4,8)!=='ftyp'||receipt.bytes!==mp4.length||hash(mp4)!==receipt.sha256||poster.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||hash(poster)!==receipt.poster_sha256)throw Error('Video checksum mismatch.');
}
