import {appPath} from '../../lib/app-path.ts';
import {createSessionBootstrap} from '../../lib/session-bootstrap.ts';

export type MediaItem<T=unknown> = {
  id:string;
  status:'queued'|'running'|'completed'|'failed'|'cancelled';
  receipt?:T;
  artifacts?:{role:string; mime:string; url:string}[];
};

export function artifact<T>(item:MediaItem<T>, role:string, mime:string):string {
  const file=item.artifacts?.find(f=>f.role===role && f.mime===mime);
  if (!file || typeof file.url!=='string' || !file.url.startsWith('/') ||
      file.url.startsWith('//') || /[\\\x00-\x1F]/.test(file.url) ||
      !new URL(file.url, 'https://local.invalid').pathname.startsWith(appPath('/api/media/'))) {
    throw new Error('The result is missing a playable file. Check your media library.');
  }
  return appPath(file.url);
}

export async function mediaRequest<T>(method:'GET'|'POST'|'DELETE', id?:string, input?:unknown, signal?:AbortSignal):Promise<T> {
  const headers=new Headers({Accept:'application/json'});
  if(method!=='GET' || !id) {
    const session=createSessionBootstrap();
    try {
      await session.ensureReady();
      const token=session.getToken();
      if(!token)throw Error('Session expired. Reload the page.');
      if(method!=='GET')headers.set('x-csrf-token',token);
    } finally { session.dispose(); }
  }
  if(method==='POST') {
    headers.set('Content-Type','application/json');
    headers.set('Idempotency-Key', crypto.randomUUID());
  }
  if (id !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw Error('Invalid media reference.');
  const response=await fetch(appPath('/api/media'+(id?'/'+id:'')),{
    method,signal,headers,cache:'no-store',credentials:'same-origin',redirect:'error',
    ...(method==='POST'?{body:JSON.stringify(input)}:{}),
  });
  if (!response.ok) {
    const errors: Record<number,string> = {
      400:'Check the settings and try again.',
      401:'Sign in to use your private media library.',
      403:'Access was denied. Reload the page to refresh your session.',
      404:'The model or result is unavailable.',
      409:'Another request is in progress. Check your media library.',
      413:'This result would exceed your storage allowance.',
      429:'Your allowance or the shared queue is full. Try again later.',
      503:'This worker is unavailable. Try again later.',
    };
    throw Error(errors[response.status] || 'Could not reach the media service. Check your library before submitting again.');
  }
  return response.status===204 ? undefined as T : response.json();
}
