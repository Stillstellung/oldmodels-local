export const MUSICVAE_ID = 'musicvae-mel-2bar-small';
export const MUSICVAE_RUNTIME = 'magenta-1.23.1-tfjs-2.7.0-cpu-v1';
export const PLAYBACK_ID = 'oldmodels-synth-v2';
export type Melody = { notes: { pitch: number; quantizedStartStep: number; quantizedEndStep: number }[]; totalQuantizedSteps: number; quantizationInfo: { stepsPerQuarter: number } };
export type AudioParameters = { seed: number; temperature: number; tempo: number };
export type Playback = {instrument:'soft'|'piano'|'organ'|'pluck'; transpose:number; swing:number; loop:boolean};
export const DEFAULT_PLAYBACK:Playback={instrument:'soft',transpose:0,swing:0,loop:false};
export type Transformation={type:'variation';strength:number;source:Melody}|{type:'blend';x:number;y:number;corners:Melody[]};
export type AudioRecipe = { version: 1; model_id: typeof MUSICVAE_ID; runtime_id: typeof MUSICVAE_RUNTIME; parameters: AudioParameters; sequence: Melody; created_at: string; playback: 'oldmodels-soft-synth-v1'|typeof PLAYBACK_ID; playback_settings?:Playback; operation?:string; transformation?:Transformation };

export function playbackFrom(value:unknown):Playback {
  if(value===undefined)return {...DEFAULT_PLAYBACK};
  const p=value as Playback;
  if(!p || !['soft','piano','organ','pluck'].includes(p.instrument) || !Number.isInteger(p.transpose) || p.transpose < -12 || p.transpose>12 || !Number.isFinite(p.swing) || p.swing<0 || p.swing>.5 || typeof p.loop!=='boolean')throw Error('Invalid playback settings.');
  return {instrument:p.instrument,transpose:p.transpose,swing:p.swing,loop:p.loop};
}
function performed(sequence:Melody,settings:Playback) {
  const p=playbackFrom(settings);
  // Delay the off-beat eighth, with a continuous mapping for its sixteenth notes.
  const time=(step:number)=>Math.floor(step/4)*4+(step%4<=2?(step%4)*(1+p.swing):2*(1+p.swing)+(step%4-2)*(1-p.swing));
  return melodyFrom(sequence).notes.map(n=>{
    const pitch=n.pitch+p.transpose;
    if(pitch<0||pitch>127)throw Error('Transposed note is outside MIDI range.');
    return {pitch,start:time(n.quantizedStartStep),end:time(n.quantizedEndStep)};
  });
}

export function validParameters(p: AudioParameters) {
  return Number.isInteger(p.seed) && p.seed >= 0 && p.seed <= 4294967295 &&
    Number.isFinite(p.temperature) && p.temperature >= .1 && p.temperature <= 1.5 &&
    Number.isInteger(p.tempo) && p.tempo >= 60 && p.tempo <= 180;
}
export function melodyFrom(value: unknown): Melody {
  const s = value as Melody;
  if (!s || s.totalQuantizedSteps !== 32 || s.quantizationInfo?.stepsPerQuarter !== 4 || !Array.isArray(s.notes) || s.notes.length > 32) throw Error('Expected a two-bar MusicVAE melody.');
  let end = 0;
  const notes = s.notes.map(n => {
    if (!n || !Number.isInteger(n.pitch) || n.pitch < 21 || n.pitch > 108 ||
      !Number.isInteger(n.quantizedStartStep) || !Number.isInteger(n.quantizedEndStep) ||
      n.quantizedStartStep < end || n.quantizedEndStep <= n.quantizedStartStep || n.quantizedEndStep > 32) throw Error('The melody contains an invalid note.');
    end = n.quantizedEndStep;
    return { pitch: n.pitch, quantizedStartStep: n.quantizedStartStep, quantizedEndStep: n.quantizedEndStep };
  });
  return { notes, totalQuantizedSteps: 32, quantizationInfo: { stepsPerQuarter: 4 } };
}
export function recipeFrom(value: unknown): AudioRecipe {
  const r = value as AudioRecipe;
  if (!r || r.version !== 1 || r.model_id !== MUSICVAE_ID || r.runtime_id !== MUSICVAE_RUNTIME ||
    !['oldmodels-soft-synth-v1',PLAYBACK_ID].includes(r.playback) || !r.parameters || !validParameters(r.parameters) ||
    typeof r.created_at !== 'string' || !Number.isFinite(Date.parse(r.created_at))) throw Error('Choose an Old Models MusicVAE recipe.');
  let transformation:Transformation|undefined;
  const t=r.transformation;
  if(t!==undefined) {
    const unit=(v:number)=>Number.isFinite(v)&&v>=0&&v<=1;
    if(t?.type==='variation'&&unit(t.strength))transformation={type:'variation',strength:t.strength,source:melodyFrom(t.source)};
    else if(t?.type==='blend'&&unit(t.x)&&unit(t.y)&&Array.isArray(t.corners)&&t.corners.length===4)transformation={type:'blend',x:t.x,y:t.y,corners:t.corners.map(melodyFrom)};
    else throw Error('Invalid melody transformation.');
  }
  return { version: 1, model_id: MUSICVAE_ID, runtime_id: MUSICVAE_RUNTIME,
    parameters: {seed: r.parameters.seed, temperature: r.parameters.temperature, tempo: r.parameters.tempo},
    sequence: melodyFrom(r.sequence), created_at: r.created_at, playback:r.playback,
    playback_settings:playbackFrom(r.playback_settings),operation:typeof r.operation==='string'?r.operation.slice(0,100):undefined,transformation };
}
export function noteName(pitch: number) { return ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B'][pitch % 12] + (Math.floor(pitch / 12) - 1); }

// Standard MIDI file, format 0. One monophonic track at 480 ticks per quarter.
export function melodyMidi(sequence: Melody, tempo: number, settings:Playback=DEFAULT_PLAYBACK): Uint8Array<ArrayBuffer> {
  const notes = performed(sequence,settings);
  if (!Number.isInteger(tempo) || tempo < 60 || tempo > 180) throw Error('Invalid tempo.');
  const micros = Math.round(60000000 / tempo);
  const events = [{ tick: 0, order: 0, data: [0xff,0x51,3,(micros >> 16) & 255,(micros >> 8) & 255,micros & 255] },
    { tick: 0, order: 1, data: [0xff,0x58,4,4,2,24,8] }];
  // General MIDI program is a listening hint; the WAV uses our own small synth.
  events.push({tick:0,order:1,data:[0xc0,{soft:88,piano:0,organ:16,pluck:24}[settings.instrument]]});
  for (const n of notes) {
    events.push({tick: Math.round(n.start * 120), order: 3, data: [0x90,n.pitch,80]},
      {tick: Math.round(n.end * 120), order: 2, data: [0x80,n.pitch,0]});
  }
  events.push({tick: 3840, order: 4, data: [0xff,0x2f,0]});
  events.sort((a,b) => a.tick - b.tick || a.order - b.order);
  const track: number[] = []; let tick = 0;
  for (const event of events) {
    let delta = event.tick - tick; const bytes = [delta & 127];
    while ((delta >>= 7) > 0) bytes.unshift((delta & 127) | 128);
    track.push(...bytes,...event.data); tick = event.tick;
  }
  const length = track.length;
  return new Uint8Array([77,84,104,100,0,0,0,6,0,0,0,1,1,224,77,84,114,107,
    (length >>> 24)&255,(length >>> 16)&255,(length >>> 8)&255,length&255,...track]);
}

// A listening renderer, not a neural vocoder. No soundfonts or remote samples.
export function melodyWav(sequence: Melody, tempo: number, settings:Playback=DEFAULT_PLAYBACK): Uint8Array<ArrayBuffer> {
  const notes = performed(sequence,settings);
  if (!Number.isInteger(tempo) || tempo < 60 || tempo > 180) throw Error('Invalid tempo.');
  const rate = 22050, stepSeconds = 60 / tempo / 4, samples = Math.ceil(32 * stepSeconds * rate);
  const pcm = new Float32Array(samples);
  const harmonics={soft:[1,.2,.07],piano:[1,.35,.12,.08],organ:[1,.5,.3,.15],pluck:[1,.45,.2,.1,.06]}[settings.instrument];
  const decay={soft:.6,piano:2.5,organ:0,pluck:5}[settings.instrument];
  for (const note of notes) {
    const start = Math.round(note.start * stepSeconds * rate), end = Math.min(samples, Math.round(note.end * stepSeconds * rate));
    const frequency = 440 * 2 ** ((note.pitch - 69) / 12);
    for (let i = start; i < end; i++) {
      const t = (i - start) / rate;
      const envelope = Math.min(1,t/.008,(end-i)/rate/(settings.instrument==='soft'?.045:.025)) * Math.exp(-t*decay);
      const phase = 2 * Math.PI * frequency * t;
      const tone=harmonics.reduce((sum,gain,h)=>sum+(frequency*(h+1)<rate/2?gain*Math.sin((h+1)*phase):0),0);
      pcm[i] = .22 * envelope * tone;
    }
  }
  const bytes = new Uint8Array(44 + samples * 2), view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) => [...value].forEach((c,i) => { bytes[offset+i] = c.charCodeAt(0); });
  text(0,'RIFF');view.setUint32(4,bytes.length-8,true);text(8,'WAVE');text(12,'fmt ');
  view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
  view.setUint32(24,rate,true);view.setUint32(28,rate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);
  text(36,'data');view.setUint32(40,samples*2,true);
  pcm.forEach((sample,i) => view.setInt16(44+i*2,Math.round(Math.max(-1,Math.min(1,sample))*32767),true));
  return bytes;
}

export type MusicVaeSave = {
  model: 'musicvae';
  notes: {pitch: number; start: number; end: number}[];
  tempo: number;
  seed: number;
  recipe?: AudioRecipe;
};

// Browser submissions describe notes only. Never accept arbitrary media bytes.
export function musicVaeRequest(value: unknown): MusicVaeSave {
  const r = value as MusicVaeSave;
  if (!r || r.model !== 'musicvae' || !Array.isArray(r.notes) || !r.notes.length || r.notes.length > 32 ||
      Object.keys(r).some(k=>!['model','notes','tempo','seed','recipe'].includes(k)) ||
      !validParameters({seed:r.seed,tempo:r.tempo,temperature:1})) throw Error('Invalid MusicVAE save.');
  const notes = r.notes.map(n=>{
    if(!n || Object.keys(n).length !== 3 || !Number.isInteger(n.start) || !Number.isInteger(n.end)) {
      throw Error('Invalid MusicVAE note.');
    }
    return {pitch:n.pitch, start:n.start, end:n.end};
  });
  const sequence = melodyFrom({notes:notes.map(n=>({pitch:n.pitch,quantizedStartStep:n.start,quantizedEndStep:n.end})),
      totalQuantizedSteps:32, quantizationInfo:{stepsPerQuarter:4}});
  const result:MusicVaeSave = {model:'musicvae',notes,tempo:r.tempo,seed:r.seed};
  if (r.recipe !== undefined) {
    const recipe = recipeFrom(r.recipe);
    if (recipe.parameters.seed !== r.seed || recipe.parameters.tempo !== r.tempo ||
        JSON.stringify(recipe.sequence) !== JSON.stringify(sequence)) throw Error('MusicVAE recipe mismatch.');
    result.recipe = recipe;
  }
  return result;
}

export function musicVaeSequence(r:MusicVaeSave): Melody {
  return {
    notes:r.notes.map(n=>({pitch:n.pitch,quantizedStartStep:n.start,quantizedEndStep:n.end})),
    totalQuantizedSteps:32, quantizationInfo:{stepsPerQuarter:4},
  };
}

export function musicVaeMidi(value:unknown): Uint8Array<ArrayBuffer> {
  const r = musicVaeRequest(value);
  return melodyMidi(musicVaeSequence(r),r.tempo,r.recipe?.playback_settings);
}
