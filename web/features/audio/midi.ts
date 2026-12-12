import { melodyFrom, type Melody } from './music.ts';
export type MidiFile={tempo:number;tracks:{name:string;notes:{pitch:number;start:number;end:number}[];steps:number}[]};

/** Read bounded Standard MIDI format 0/1 note tracks without a runtime dependency. */
export function readMidi(bytes:Uint8Array):MidiFile {
  if(bytes.length>512*1024)throw Error('Choose a MIDI file smaller than 512 KB.');
  let pos=0,events=0;
  function take(n:number){if(n<0||pos+n>bytes.length)throw Error('Truncated MIDI file.');const value=bytes.slice(pos,pos+n);pos+=n;return value;}
  function u16(){const b=take(2);return b[0]*256+b[1];}
  function u32(){const b=take(4);return b[0]*16777216+b[1]*65536+b[2]*256+b[3];}
  const string=(b:Uint8Array)=>new TextDecoder().decode(b);
  function variable(){let n=0;for(let i=0;i<4;i++){const b=take(1)[0];n=n*128+(b&127);if(!(b&128))return n;}throw Error('Invalid MIDI timing.');}
  if(string(take(4))!=='MThd'||u32()!==6)throw Error('Choose a Standard MIDI file.');
  const format=u16(),count=u16(),division=u16();
  if(format>1||count<1||count>64||!division||(division&32768))throw Error('Use format 0/1 MIDI with musical beat timing.');
  const tracks:MidiFile['tracks']=[];let tempo=120,foundTempo=false;
  for(let track=0;track<count;track++){
    if(string(take(4))!=='MTrk')throw Error('Invalid MIDI track.');
    const length=u32(),end=pos+length;if(end>bytes.length)throw Error('Truncated MIDI track.');
    let tick=0,running=0,name=`Track ${track+1}`;const active=new Map<number,number>(),notes:MidiFile['tracks'][number]['notes']=[];
    while(pos<end){
      if(++events>20000)throw Error('This MIDI file contains too many events.');
      tick+=variable();if(tick/division>4096)throw Error('Choose a shorter MIDI file.');
      let status=take(1)[0];if(status<128){if(!running)throw Error('Invalid MIDI running status.');pos--;status=running;}
      if(status===255){
        const type=take(1)[0],data=take(variable());
        if(type===3)name=string(data).slice(0,80);
        if(type===81&&data.length===3&&!foundTempo){const micros=data[0]*65536+data[1]*256+data[2];if(micros>0){tempo=Math.round(60000000/micros);foundTempo=true;}}
        if(type===88&&data.length>=2&&(data[0]!==4||data[1]!==2))throw Error('Use 4/4 MIDI for this two-bar model.');
        if(type===47){pos=end;break;}continue;
      }
      if(status===240||status===247){take(variable());running=0;continue;}
      if(status<128||status>=240)throw Error('Unsupported MIDI message.');
      running=status;const type=status>>4,channel=status&15,a=take(1)[0],b=type===12||type===13?0:take(1)[0];
      if(a>127||b>127)throw Error('Invalid MIDI data.');
      if(channel===9)continue; // This checkpoint is melodic, not a drum model.
      const key=channel*128+a;
      if(type===9&&b>0){if(active.has(key))throw Error('Overlapping notes of the same pitch.');active.set(key,tick);}
      if(type===8||(type===9&&b===0)){const start=active.get(key);if(start!==undefined){notes.push({pitch:a,start:start/division*4,end:tick/division*4});active.delete(key);}}
      if(pos>end)throw Error('Invalid MIDI track length.');
    }
    if(active.size)throw Error('MIDI notes are missing their end events.');
    if(notes.length)tracks.push({name,notes:notes.sort((a,b)=>a.start-b.start||b.pitch-a.pitch),steps:Math.ceil(Math.max(...notes.map(n=>n.end)))});
  }
  if(!tracks.length)throw Error('No melodic notes found. Drum tracks are not supported by this checkpoint.');
  return {tempo:Math.min(180,Math.max(60,tempo)),tracks};
}
export function midiWindow(file:MidiFile,track:number,bar:number):Melody {
  if(!file.tracks[track]||!Number.isInteger(bar)||bar<1)throw Error('Choose a track and starting bar.');
  const start=(bar-1)*16;
  const notes=file.tracks[track].notes.filter(n=>n.end>start&&n.start<start+32).map(n=>({pitch:n.pitch,quantizedStartStep:Math.max(0,Math.round(n.start-start)),quantizedEndStep:Math.min(32,Math.round(n.end-start))})).filter(n=>n.quantizedEndStep>n.quantizedStartStep);
  try{return melodyFrom({notes,totalQuantizedSteps:32,quantizationInfo:{stepsPerQuarter:4}});}
  catch{throw Error('Choose a monophonic passage with notes from A0 to C8. Chords and overlapping notes do not fit this melody checkpoint.');}
}
