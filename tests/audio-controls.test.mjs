import test from 'node:test';import assert from 'node:assert/strict';
import {musicVaeRequest,musicVaeMidi,melodyMidi,melodyWav,DEFAULT_PLAYBACK,recipeFrom,MUSICVAE_ID,MUSICVAE_RUNTIME} from '../web/features/audio/music.ts';
import {readMidi,midiWindow} from '../web/features/audio/midi.ts';
import {audioRequest} from '../web/features/audio/inference.ts';
const melody={totalQuantizedSteps:32,quantizationInfo:{stepsPerQuarter:4},notes:[{pitch:60,quantizedStartStep:2,quantizedEndStep:4},{pitch:64,quantizedStartStep:8,quantizedEndStep:12}]};
test('MIDI import round-trips note timing and rejects truncated or incompatible files',()=>{
 const bytes=melodyMidi(melody,120),parsed=readMidi(bytes);assert.equal(parsed.tempo,120);assert.deepEqual(midiWindow(parsed,0,1),melody);
 for(let n=0;n<bytes.length;n++)assert.throws(()=>readMidi(bytes.slice(0,n)));
 const poly=structuredClone(parsed);poly.tracks[0].notes.push({pitch:67,start:2,end:4});assert.throws(()=>midiWindow(poly,0,1),/monophonic/);
 assert.throws(()=>readMidi(new Uint8Array(600000)));assert.throws(()=>midiWindow(parsed,0,NaN));
});
test('playback controls change performance without modifying editable notes',()=>{
 const original=structuredClone(melody),settings={instrument:'piano',transpose:12,swing:.5,loop:true};
 const notes=readMidi(melodyMidi(melody,120,settings)).tracks[0].notes;
 assert.equal(notes[0].pitch,72);assert.equal(notes[0].start,3);assert.equal(notes[0].end,4);
 assert.notDeepEqual(melodyWav(melody,120),melodyWav(melody,120,settings));assert.deepEqual(melody,original);
 for(const instrument of ['soft','piano','organ','pluck']){
  const wav=Buffer.from(melodyWav(melody,60,{...DEFAULT_PLAYBACK,instrument,transpose:12,swing:.5}));
  let peak=0;for(let i=44;i<wav.length;i+=2)peak=Math.max(peak,Math.abs(wav.readInt16LE(i)));assert.ok(peak>0&&peak<32767*.7);
 }
 const recipe=recipeFrom({version:1,model_id:MUSICVAE_ID,runtime_id:MUSICVAE_RUNTIME,parameters:{seed:42,temperature:.5,tempo:120},sequence:melody,created_at:new Date().toISOString(),playback:'oldmodels-soft-synth-v1',playback_settings:settings});assert.deepEqual(recipe.playback_settings,settings);
});
test('audio model controls bound paid work and reject unexpected fields',()=>{
 const vits={model:'vits',text:'Hello.',seed:42,speed:1,variation:.667,timing:.8};assert.deepEqual(audioRequest(vits),vits);
 for(const override of [{text:'x'.repeat(201)},{speed:0},{seed:-1},{text:'\0'},{timing:NaN},{prompt:'extra'}])assert.throws(()=>audioRequest({...vits,...override}));
 const riff={model:'riffusion',text:'Piano',seed:42,steps:20,guidance:7.5};assert.deepEqual(audioRequest(riff),riff);assert.throws(()=>audioRequest({...riff,steps:100}));
});
test('additional audio models retain bounded controls and disallow mixed request shapes',()=>{
 const sound={model:'audioldm',text:'Rain on a metal roof',seed:42,steps:50,guidance:2.5,duration:5};
 const music={model:'musicgen',text:'Piano trio',seed:42,temperature:1,guidance:3,duration:10};
 for(const request of [sound,music]){
  assert.deepEqual(audioRequest(request),request);
  for(const change of [{duration:30},{duration:7},{guidance:NaN},{seed:true},{text:''},{model:'unknown'}])assert.throws(()=>audioRequest({...request,...change}));
 }
 assert.throws(()=>audioRequest({...sound,steps:21}));assert.throws(()=>audioRequest({...music,temperature:0}));
 assert.throws(()=>audioRequest({...music,steps:50}));
});

test('saved MusicVAE notes produce a matching MIDI file and reject invalid or mismatched recipes',()=>{
 const recipe={version:1,model_id:MUSICVAE_ID,runtime_id:MUSICVAE_RUNTIME,parameters:{seed:42,temperature:.5,tempo:120},sequence:melody,created_at:'2026-01-01T00:00:00.000Z',playback:'oldmodels-soft-synth-v1'};
 const notes=[{pitch:60,start:2,end:4},{pitch:64,start:8,end:12}];
 const request={model:'musicvae',notes,tempo:120,seed:42,recipe};
 assert.deepEqual(musicVaeRequest(request).notes,notes);
 assert.deepEqual(midiWindow(readMidi(musicVaeMidi(request)),0,1),melody);
 for(const change of [{notes:[]},{notes:[notes[0],{...notes[1],start:3}]},{notes:[{...notes[0],pitch:200}]},
    {notes:[{...notes[0],end:33}]},{notes:[{...notes[0],start:1.5}]},{seed:-1},{seed:43},{tempo:119},
    {notes:[notes[0]]},{notes:[{...notes[0],extra:true}]},{extra:true}]){
  assert.throws(()=>musicVaeRequest({...request,...change}));
 }
});
