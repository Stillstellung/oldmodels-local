import {createHash} from 'node:crypto';
import audioLock from '../../../services/workers/audio/artifact-lock.json' with {type:'json'};
import extraLock from '../../../config/audio-extra-artifact-lock.json' with {type:'json'};
import {audioRequest,type AudioOutput,type AudioRequest} from './inference.ts';
const hash=(value:Uint8Array)=>createHash('sha256').update(value).digest('hex');
// All four workers emit canonical, mono, little-endian PCM16 WAV.
function verifyPcm(wav:Buffer, sampleRate:number, duration:number) {
  const bytes=wav.length-44;
  if(bytes<=0 || bytes%2 || wav.readUInt32LE(4)!==wav.length-8 || wav.toString('ascii',12,16)!=='fmt ' ||
     wav.readUInt32LE(16)!==16 || wav.readUInt16LE(20)!==1 || wav.readUInt16LE(22)!==1 ||
     wav.readUInt32LE(24)!==sampleRate || wav.readUInt32LE(28)!==2*sampleRate ||
     wav.readUInt16LE(32)!==2 || wav.readUInt16LE(34)!==16 ||
     wav.toString('ascii',36,40)!=='data' || wav.readUInt32LE(40)!==bytes ||
     bytes!==Math.round(duration*sampleRate)*2) throw Error('Unexpected WAV encoding');
}

export function verifyAudio(result:AudioOutput,parameters:AudioRequest) {
  const model=parameters.model,receipt=result?.receipt;
  if(!receipt||typeof result.wav!=='string'||result.wav.length>4000000||receipt.model!==model)throw Error('Invalid worker output');
  const returned=audioRequest(receipt.parameters);
  if(Object.keys(parameters).some(key=>parameters[key as keyof AudioRequest]!==returned[key as keyof AudioRequest]))throw Error('Audio parameters changed');
  const wav=Buffer.from(result.wav,'base64');
  if(wav.subarray(0,4).toString()!=='RIFF'||wav.subarray(8,12).toString()!=='WAVE'||wav.length!==receipt.bytes||hash(wav)!==receipt.sha256||
      !Number.isFinite(receipt.duration_seconds)||receipt.duration_seconds<=0||receipt.duration_seconds>30)throw Error('Invalid WAV receipt');
  if(receipt.version!==1 || receipt.encoding!=='PCM16 WAV' || receipt.channels!==1)throw Error('Invalid audio encoding');
  verifyPcm(wav,receipt.sample_rate,receipt.duration_seconds);
  if(model==='vits'||model==='riffusion'){
    if(receipt.artifact_lock_sha256!==hash(Buffer.from(JSON.stringify(audioLock,null,2)+'\n')) ||
       receipt.source_revision!==audioLock[model].revision || receipt.sample_rate!==(model==='vits'?22050:44100)) {
      throw Error('Invalid audio profile');
    }
  }
  if(model==='audioldm'||model==='musicgen'){
    if(receipt.artifact_lock_sha256!==hash(Buffer.from(JSON.stringify(extraLock,null,2)+'\n'))||receipt.source_revision!==extraLock[model].revision||
      receipt.sample_rate!==(model==='audioldm'?16000:32000)||receipt.channels!==1||receipt.duration_seconds!==parameters.duration)throw Error('Invalid audio profile');
  }
  if(model==='riffusion'){
    if(typeof result.spectrogram!=='string'||result.spectrogram.length>2000000||Buffer.from(result.spectrogram,'base64').subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||hash(Buffer.from(result.spectrogram,'base64'))!==receipt.spectrogram_sha256)throw Error('Invalid spectrogram');
  }
}
