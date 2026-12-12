/* Isolated legacy runtime. All libraries and checkpoint shards are local assets. */
let model, busy = false;
// Authoritative hashes come from config/audio-assets.json in the app bundle.
// Limit every legacy client fetch to a verified, local checkpoint component.
async function loadModel(files) {
  const root = new URL('checkpoints/mel_2bar_small/', self.location.href);
  const pins = new Map(files.map(file=>[new URL(file.path.split('/').pop(),root).href,file]));
  const originalFetch = self.fetch;
  self.fetch = async (input,options) => {
    const url = new URL(input instanceof Request?input.url:input,self.location.href);
    const pin = pins.get(url.href);
    if (!pin) throw Error('Unexpected MusicVAE dependency');
    const response = await originalFetch.call(self,url,{...options,redirect:'error'});
    if (!response.ok) throw Error('Missing checkpoint');
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength !== pin.bytes) throw Error('Incomplete checkpoint');
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(hash,n=>n.toString(16).padStart(2,'0')).join('') !== pin.sha256) throw Error('Checkpoint mismatch');
    return new Response(bytes,{headers:{'Content-Type':response.headers.get('Content-Type')||'application/octet-stream'}});
  };
  try {
    if (!self.tf) importScripts('vendor/tf-2.7.0.min.js','vendor/music-vae-1.23.1.js');
    await tf.setBackend('cpu');
    await tf.ready();
    model = new music_vae.MusicVAE(root.href.slice(0,-1));
    await model.initialize();
  } finally {self.fetch = originalFetch;}
}
function randomStream(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let n = Math.imul(state ^ (state >>> 15), state | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}
self.onmessage = async ({data}) => {
  if (busy) return;
  const {seed,temperature,tempo} = data || {};
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295 || !Number.isFinite(temperature) || temperature < .1 || temperature > 1.5 || !Number.isInteger(tempo) || tempo < 60 || tempo > 180) {
    self.postMessage({type:'error',message:'Invalid melody settings.'});return;
  }
  busy = true;
  const originalRandom = Math.random;
  try {
    if (!model) {
      self.postMessage({type:'status',message:'Loading MusicVAE…'});
      await loadModel(data.files);
    }
    self.postMessage({type:'status',message:'Generating melody…'});
    // Both latent sampling and decoder sampling use the worker-local RNG.
    // Saved notes are authoritative; seeds are not a cross-runtime guarantee.
    Math.random = randomStream(seed);
    const started = performance.now();
    let sequence,sequences;
    if(data.operation==='variation') {
      if(!Number.isFinite(data.strength)||data.strength<0||data.strength>1)throw Error('Invalid variation');
      [sequence]=await model.similar(data.sequence,1,1-data.strength,temperature);
    } else if(data.operation==='corners') {
      sequences=await model.sample(4,temperature,undefined,4,tempo);
    } else if(data.operation==='blend') {
      if(!Array.isArray(data.corners)||data.corners.length!==4||![data.x,data.y].every(v=>Number.isFinite(v)&&v>=0&&v<=1))throw Error('Invalid pad');
      const encoded=await model.encode(data.corners);
      let z;
      try {
        z=tf.tidy(()=>{
          const {x,y}=data,weights=tf.tensor2d([[(1-x)*(1-y),x*(1-y),(1-x)*y,x*y]]);
          return weights.matMul(encoded);
        });
        [sequence]=await model.decode(z,temperature,undefined,4,tempo);
      } finally {encoded.dispose();z?.dispose();}
    } else [sequence]=await model.sample(1,temperature,undefined,4,tempo);
    self.postMessage({type:'result',sequence,sequences,elapsed_ms:Math.round(performance.now()-started)});
  } catch {
    model?.dispose(); model = undefined;
    self.postMessage({type:'error',message:'MusicVAE could not finish. Check the local checkpoint files and available memory.'});
  } finally { Math.random = originalRandom; busy = false; }
};
