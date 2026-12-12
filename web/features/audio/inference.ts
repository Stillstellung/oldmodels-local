import {mediaRequest} from './media-request.ts';
export const neuralAudioModels=['vits','riffusion','audioldm','musicgen'] as const;
export type NeuralAudioModel=typeof neuralAudioModels[number];
export type SpeechRequest = {model:'vits'; text:string; seed:number; speed:number; variation:number; timing:number};
export type RiffusionRequest = {model:'riffusion'; text:string; seed:number; steps:number; guidance:number};
export type AudioLdmRequest = {model:'audioldm'; text:string; seed:number; steps:number; guidance:number; duration:number};
export type MusicGenRequest = {model:'musicgen'; text:string; seed:number; temperature:number; guidance:number; duration:number};
export type AudioRequest = SpeechRequest | RiffusionRequest | AudioLdmRequest | MusicGenRequest;
export type AudioReceipt = {version:1; model:NeuralAudioModel; parameters:AudioRequest; sample_rate:number; channels:1;
  encoding:string; duration_seconds:number; bytes:number; sha256:string; function_seconds:number; source_revision:string;
  artifact_lock_sha256:string; modal_image_id:string|null; runtime_profile?:'local-port'; device?:string; voice?:string; decoder?:string; spectrogram_sha256?:string};
export type AudioOutput = {wav:string; receipt:AudioReceipt; spectrogram?:string};

export function audioRequest(value: unknown): AudioRequest {
  return mediaRequest(value, 'audio') as AudioRequest;
}
