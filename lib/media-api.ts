import { createRateLimiter, throttleResponse } from '../services/http/rate-limit.mjs';
import { accountDatabase } from './account-database';
import { libraryOwner } from './library-owner';
import { mediaLibrary } from '../services/media/library.mjs';
import { storage } from '../services/media/artifacts.mjs';

const headers = {'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const error = (code:string,status:number) => Response.json({error:code},{status,headers});
const statusCodes:Record<string,number> = {not_found:404,invalid_request:400,idempotency_conflict:409,
  quota_exceeded:429,queue_full:429,budget_exhausted:429,unavailable:503};

export async function mediaApi(request:Request, id?:string, role?:string) {
  if (process.env.OLD_MODELS_MEDIA_ENABLED !== '1') return error('not_found',404);
  try {
    const owner=await libraryOwner(request,request.method!=='GET' && request.method!=='HEAD');
    const library=mediaLibrary(accountDatabase(),storage());
    if (role && id) return await library.file(owner,id,role,request.headers.get('range'));
    if (request.method==='DELETE' && id) {
      await library.remove(owner,id);
      return new Response(null,{status:204,headers});
    }
    if (request.method==='POST') {
      if (process.env.OLD_MODELS_MEDIA_PROVIDER==='modal') {
        const throttle=createRateLimiter({db:accountDatabase(),secret:process.env.OLD_MODELS_SESSION_SECRET});
        const result=await throttle('create',owner);
        if(!result.allowed) return throttleResponse(result.retryAfter);
      }
      if (request.headers.get('content-type')?.split(';')[0]!=='application/json') return error('invalid_request',415);
      const reader=request.body?.getReader();
      if (!reader) return error('invalid_request',400);
      const chunks:Uint8Array[]=[];
      let size=0;
      for (;;) {
        const {value,done}=await reader.read();
        if (done) break;
        size+=value.length;
        if (size>32768) {await reader.cancel();return error('too_large',413);}
        chunks.push(value);
      }
      let body;
      try {body=JSON.parse(Buffer.concat(chunks).toString('utf8'));} catch {return error('invalid_request',400);}
      const result=await library.submit(owner,request.headers.get('idempotency-key'),body);
      return Response.json(result,{status:result.status==='completed'?200:202,headers});
    }
    return Response.json(id?await library.get(owner,id):await library.list(owner),{headers});
  } catch (e) {
    const {code,status}=e as {code?:string;status?:number};
    if (status && [401,403,404].includes(status)) return error('access_denied',status);
    if (code && Object.hasOwn(statusCodes,code)) return error(code,statusCodes[code]);
    return error('unavailable',503);
  }
}
