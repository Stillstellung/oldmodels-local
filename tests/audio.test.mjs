import test from 'node:test';
import assert from 'node:assert/strict';
import { melodyFrom, melodyMidi, melodyWav, recipeFrom, validParameters, MUSICVAE_ID, MUSICVAE_RUNTIME } from '../web/features/audio/music.ts';
import { audioModels } from '../web/features/audio/catalog.ts';
const melody = {totalQuantizedSteps:32,quantizationInfo:{stepsPerQuarter:4},notes:[
  {pitch:60,quantizedStartStep:0,quantizedEndStep:4},
  {pitch:64,quantizedStartStep:4,quantizedEndStep:8},
  {pitch:67,quantizedStartStep:16,quantizedEndStep:32},
]};
test('audio MIDI encodes a two-bar track and closes adjacent notes before starting new notes',()=>{
  const bytes = Buffer.from(melodyMidi(melody,120));
  assert.equal(bytes.toString('ascii',0,4),'MThd');assert.equal(bytes.readUInt16BE(12),480);
  assert.equal(bytes.readUInt32BE(18),bytes.length-22);
  let i=22,tick=0;const notes=[];
  while(i<bytes.length){let delta=0,b;do{b=bytes[i++];delta=(delta<<7)+(b&127);}while(b&128);tick+=delta;
    const status=bytes[i++];if(status===0xff){const kind=bytes[i++],length=bytes[i++];if(kind===0x51)assert.deepEqual([...bytes.subarray(i,i+length)],[7,161,32]);i+=length;}
    else if(status===0xc0){i++;}
    else {notes.push([tick,status,bytes[i++],bytes[i++]]);}}
  assert.deepEqual(notes,[[0,0x90,60,80],[480,0x80,60,0],[480,0x90,64,80],[960,0x80,64,0],[1920,0x90,67,80],[3840,0x80,67,0]]);assert.equal(tick,3840);
});
test('audio listening WAV is playable PCM with exact duration and headroom',()=>{
  const data=Buffer.from(melodyWav(melody,120));
  assert.equal(data.toString('ascii',0,4),'RIFF');assert.equal(data.toString('ascii',8,12),'WAVE');
  assert.equal(data.readUInt16LE(22),1);assert.equal(data.readUInt32LE(24),22050);
  assert.equal(data.readUInt32LE(40),4*22050*2);
  const samples=[];for(let i=44;i<data.length;i+=2)samples.push(data.readInt16LE(i));
  assert.ok(samples.some(v=>Math.abs(v)>1000));assert.ok(samples.every(v=>Math.abs(v)<32767*.3));
  assert.equal(melodyWav(melody,60).length,44+8*22050*2);
  assert.deepEqual(melodyWav(melody,120),melodyWav(melody,120));
});
test('audio recipe import preserves notes and rejects invalid or unbounded inputs',()=>{
  const recipe={version:1,model_id:MUSICVAE_ID,runtime_id:MUSICVAE_RUNTIME,parameters:{seed:42,temperature:.5,tempo:120},sequence:melody,created_at:'2026-09-10T00:00:00Z',playback:'oldmodels-soft-synth-v1'};
  assert.deepEqual(recipeFrom(JSON.parse(JSON.stringify(recipe))).sequence,recipe.sequence);
  for(const mutate of [r=>r.parameters.tempo=0,r=>r.parameters.seed=-1,r=>r.runtime_id='unknown',r=>r.sequence.notes[0].pitch=1000,r=>r.sequence.notes[0].quantizedEndStep=100,r=>r.sequence.notes[1].quantizedStartStep=0,r=>r.sequence.totalQuantizedSteps=1000000]){const bad=structuredClone(recipe);mutate(bad);assert.throws(()=>recipeFrom(bad));}
  assert.equal(validParameters({seed:0,temperature:1.5,tempo:180}),true);
  assert.throws(()=>melodyFrom(null));assert.throws(()=>melodyWav(melody,Infinity));
});
test('audio timeline is chronological and distinguishes unavailable weights from the browser prototype',()=>{
  assert.equal(new Set(audioModels.map(m=>m.id)).size,audioModels.length);
  assert.deepEqual(audioModels.map(m=>m.date),audioModels.map(m=>m.date).sort());
  assert.deepEqual(audioModels.filter(m=>m.status==='prototype').map(m=>m.id),['musicvae','vits','riffusion','audioldm','musicgen']);
  for(const id of ['wavenet','audiolm','musiclm'])assert.equal(audioModels.find(m=>m.id===id).status,'missing');
});
