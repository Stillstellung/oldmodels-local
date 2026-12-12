import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { configuredR2Storage } from '../storage/r2.mjs';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const types = { wav: 'audio/wav', midi: 'audio/midi', mp4: 'video/mp4', png: 'image/png', json: 'application/json' };
export const MAX_BYTES = 16 * 1024 * 1024;
export function artifact(role, extension, data) {
  const bytes = Buffer.from(data);
  if (!Object.hasOwn(types,extension) || !bytes.length || bytes.length > MAX_BYTES ||
      !['master','spectrogram','poster','notes','preview','recipe'].includes(role)) throw Error('Invalid artifact');
  return { bytes, info: { role, mime: types[extension], key: 'media/' + randomUUID() + '.' + extension,
    sha256: digest(bytes), size: bytes.length } };
}

export async function readBounded(path,limit) {
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=await handle.stat();
    if (!stat.isFile() || stat.size<1 || stat.size>limit) throw Error('Invalid artifact size');
    const bytes=Buffer.alloc(stat.size);
    let offset=0;
    while (offset<bytes.length) {
      const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
      if (!bytesRead) throw Error('Incomplete artifact');
      offset+=bytesRead;
    }
    return bytes;
  } finally {await handle.close();}
}

export function storage(env = process.env) {
  if (env.OLD_MODELS_MEDIA_PROVIDER === 'modal') {
    const remote = configuredR2Storage(env);
    if (!remote) throw Error('Private storage is required');
    return remote;
  }
  const root = env.OLD_MODELS_MEDIA_STORAGE;
  if (env.OLD_MODELS_MEDIA_PROVIDER !== 'local' || !root || !isAbsolute(root)) throw Error('Missing private volume');
  function path(key) {
    if (!/^media\/[0-9a-f-]{36}\.(?:wav|midi|mp4|png|json)$/.test(key)) throw Error('Invalid key');
    return join(root,key);
  }
  return {
    async put(key,bytes) {
      await mkdir(join(root,'media'), { recursive:true, mode:0o700 });
      await writeFile(path(key),bytes,{ flag:'wx',mode:0o600 });
    },
    async get(key,{maxBytes=MAX_BYTES}={}) { return readBounded(path(key),Math.min(maxBytes,MAX_BYTES)); },
    async remove(key) { await rm(path(key),{force:true}); }
  };
}

export async function stage(db, files, objects) {
  for (const {info,bytes} of files) {
    await db.query("INSERT INTO media_cleanup VALUES ($1,now()+interval '1 hour')",[info.key]);
    await objects.put(info.key,bytes,{contentType:info.mime, expectedSha256:info.sha256,maxBytes:MAX_BYTES});
  }
}

export async function sweep(db, objects) {
  const {rows}=await db.query('SELECT storage_key FROM media_cleanup WHERE available_at<=now() ORDER BY available_at LIMIT 32');
  for (const {storage_key:key} of rows) {
    await objects.remove(key);
    await db.query('DELETE FROM media_cleanup WHERE storage_key=$1',[key]);
  }
}

// Only an owner-authorized record can supply a key. These short presets are
// bounded before buffering, so each served range can be checked against the master.
export async function playback(objects,info,range) {
  const headers = new Headers({'Content-Type':info.mime,'Cache-Control':'private, no-store',
    'X-Content-Type-Options':'nosniff','Accept-Ranges':'bytes','Cross-Origin-Resource-Policy':'same-origin'});
  let start=0,end=info.size-1;
  if (range !== null) {
    const match=/^bytes=(\d*)-(\d*)$/.exec(range);
    if (match?.[1]) {
      start=Number(match[1]);
      if (match[2]) end=Math.min(end,Number(match[2]));
    } else if (match?.[2]) start=Math.max(0,info.size-Number(match[2]));
    else start=-1;
    if (start<0 || start>end || !Number.isSafeInteger(start)) {
      headers.set('Content-Range','bytes */'+info.size);
      return new Response(null,{status:416,headers});
    }
    headers.set('Content-Range','bytes '+start+'-'+end+'/'+info.size);
  }
  const bytes=await objects.get(info.key,{expectedSha256:info.sha256,maxBytes:info.size});
  if (bytes.length!==info.size || digest(bytes)!==info.sha256) throw Error('Stored media failed integrity check');
  headers.set('Content-Length',String(end-start+1));
  return new Response(bytes.subarray(start,end+1),{status:range===null?200:206,headers});
}
