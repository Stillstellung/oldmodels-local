import {mediaRequest} from '../audio/media-request.ts';
export type VideoModel='text2video-zero'|'modelscope'|'cogvideo';
export type VideoRequest={model:'text2video-zero';text:string;seed:number;guidance:number;motion_x:number;motion_y:number}|{model:'modelscope';text:string;seed:number;guidance:number;steps:number}|{model:'cogvideo';text:string;seed:number};
export type VideoOutput={mp4:string;poster:string;receipt:{version:1;model:VideoModel;parameters:VideoRequest;width:number;height:number;frames:number;fps:number;duration_seconds:number;codec:'h264';pixel_format:'yuv420p';silent:true;bytes:number;sha256:string;poster_sha256:string;artifact_lock_sha256:string;[key:string]:unknown}};
export function videoRequest(value: unknown): VideoRequest {
  return mediaRequest(value, 'video') as VideoRequest;
}
