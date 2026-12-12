'use client';
import { useEffect, useRef, useState } from 'react';
import { melodyFrom, noteName, type Melody } from './music';
import { midiWindow, readMidi, type MidiFile } from './midi';
import styles from './audio.module.css';

export const EMPTY_MELODY:Melody={notes:[],totalQuantizedSteps:32,quantizationInfo:{stepsPerQuarter:4}};
export function MelodyEditor({sequence,disabled,onChange,onTempo,onError}:{sequence:Melody;disabled:boolean;onChange:(value:Melody,operation?:string)=>void;onTempo:(value:number)=>void;onError:(message:string)=>void}) {
  const [cursor,setCursor]=useState({step:0,pitch:60}),[midi,setMidi]=useState<MidiFile|null>(null),[track,setTrack]=useState(0),[bar,setBar]=useState(1);
  const [noteLength,setNoteLength]=useState(2);
  const file=useRef<HTMLInputElement>(null),scroll=useRef<HTMLDivElement>(null),drag=useRef<{step:number;pitch:number}|null>(null);
  const low=21,high=108;
  const height=(high-low+1)*18,width=768;
  useEffect(()=>{if(scroll.current)scroll.current.scrollTop=Math.max(0,(high-72)*18);},[high]);
  useEffect(()=>{
    const pane=scroll.current;if(!pane||document.activeElement!==pane.querySelector('svg'))return;
    const top=(high-cursor.pitch)*18,left=cursor.step*24;
    if(top<pane.scrollTop)pane.scrollTop=top;
    else if(top+18>pane.scrollTop+pane.clientHeight)pane.scrollTop=top+18-pane.clientHeight;
    if(left<pane.scrollLeft)pane.scrollLeft=left;
    else if(left+24>pane.scrollLeft+pane.clientWidth)pane.scrollLeft=left+24-pane.clientWidth;
  },[cursor,high]);
  function edit(start:number,end:number,pitch:number,toggle=true) {
    if(disabled)return;
    const hit=sequence.notes.find(n=>start>=n.quantizedStartStep&&start<n.quantizedEndStep&&pitch===n.pitch);
    const notes=hit&&toggle?sequence.notes.filter(n=>n!==hit):[...sequence.notes.filter(n=>n.quantizedEndStep<=start||n.quantizedStartStep>=end),{pitch,quantizedStartStep:start,quantizedEndStep:end}].sort((a,b)=>a.quantizedStartStep-b.quantizedStartStep);
    onChange(melodyFrom({...sequence,notes}));
  }
  function position(event:React.PointerEvent<SVGSVGElement>) {
    const bounds=event.currentTarget.getBoundingClientRect();
    return {step:Math.min(31,Math.max(0,Math.floor((event.clientX-bounds.left)/bounds.width*32))),pitch:Math.min(high,Math.max(low,high-Math.floor((event.clientY-bounds.top)/bounds.height*(high-low+1))))};
  }
  async function importMidi(selected:File) {
    try {if(selected.size>512*1024)throw Error('Choose a MIDI file smaller than 512 KB.');const parsed=readMidi(new Uint8Array(await selected.arrayBuffer()));setMidi(parsed);setTrack(0);setBar(1);}
    catch(error){onError(error instanceof Error?error.message:'Could not read MIDI.');}
  }
  return <section className={styles.editor} aria-label="Melody editor">
    <h2>Piano roll</h2>
    <p id="piano-help">Tap to add or remove a note; drag with a mouse to set its length. Scroll to move around the grid. With the grid focused, use arrow keys to move and Enter to toggle a note. New notes replace overlaps.</p>
    <label className={styles.field}>New note length<select disabled={disabled} value={noteLength} onChange={e=>setNoteLength(Number(e.target.value))}><option value={1}>Sixteenth note</option><option value={2}>Eighth note</option><option value={4}>Quarter note</option><option value={8}>Half note</option></select></label>
    <div className={styles.pianoScroll} ref={scroll}>
      <svg className={styles.editablePiano} width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="grid" tabIndex={disabled?-1:0} aria-disabled={disabled} aria-label={`Two-bar piano roll. Cursor ${noteName(cursor.pitch)}, step ${cursor.step+1}.`} aria-describedby="piano-help"
        onKeyDown={e=>{
          if(disabled)return;
          if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Enter',' '].includes(e.key))e.preventDefault();
          if(e.key==='ArrowLeft')setCursor(c=>({...c,step:Math.max(0,c.step-1)}));
          if(e.key==='ArrowRight')setCursor(c=>({...c,step:Math.min(31,c.step+1)}));
          if(e.key==='ArrowUp')setCursor(c=>({...c,pitch:Math.min(high,c.pitch+1)}));
          if(e.key==='ArrowDown')setCursor(c=>({...c,pitch:Math.max(low,c.pitch-1)}));
          if(e.key==='Enter'||e.key===' ')edit(cursor.step,Math.min(32,cursor.step+noteLength),cursor.pitch);
        }}
        onPointerDown={e=>{if(disabled)return;const point=position(e);drag.current=point;setCursor(point);e.currentTarget.setPointerCapture(e.pointerId);}}
        onPointerMove={e=>{if(drag.current)setCursor({...position(e),pitch:drag.current.pitch});}}
        onPointerUp={e=>{if(!drag.current)return;const start=drag.current,end=position(e);drag.current=null;const tap=start.step===end.step;edit(Math.min(start.step,end.step),tap?Math.min(32,start.step+noteLength):Math.max(start.step,end.step)+1,start.pitch,tap);}}
        onPointerCancel={()=>{drag.current=null;}}>
        {Array.from({length:high-low+1},(_,i)=>{const pitch=high-i;return <g key={pitch}><rect x={0} y={i*18} width={width} height={18} fill={[1,3,6,8,10].includes(pitch%12)?'#ededed':'#fff'}/><text x={3} y={i*18+13} fill="#888" fontSize={10}>{noteName(pitch)}</text></g>;})}
        {Array.from({length:33},(_,i)=><line key={i} x1={i*24} x2={i*24} y1={0} y2={height} stroke={i%16===0?'#555':i%4===0?'#aaa':'#ddd'}/>)}
        {sequence.notes.map((n,i)=><rect key={i} x={n.quantizedStartStep*24+1} y={(high-n.pitch)*18+1} width={(n.quantizedEndStep-n.quantizedStartStep)*24-2} height={16} fill="#333"/>)}
        <rect className={styles.pianoCursor} x={cursor.step*24+1} y={(high-cursor.pitch)*18+1} width={22} height={16} fill="none" stroke="#111" strokeWidth={2}/>
      </svg>
    </div>
    <div className={styles.actions}>
      <button type="button" disabled={disabled} onClick={()=>file.current?.click()}>Upload MIDI</button>
      <button type="button" disabled={disabled||!sequence.notes.length} onClick={()=>onChange(EMPTY_MELODY)}>Clear notes</button>
      <input ref={file} type="file" accept="audio/midi,.mid,.midi" hidden aria-label="Upload MIDI file" onChange={e=>{const selected=e.target.files?.[0];e.target.value='';if(selected)void importMidi(selected);}}/>
    </div>
    {midi&&<fieldset className={styles.midiImport} disabled={disabled}>
      <label className={styles.field}>MIDI track<select value={track} onChange={e=>{setTrack(Number(e.target.value));setBar(1);}}>{midi.tracks.map((t,i)=><option key={i} value={i}>{t.name}</option>)}</select></label>
      <label className={styles.field}>Starting bar<input type="number" min="1" max={Math.max(1,Math.ceil(midi.tracks[track].steps/16))} step="1" value={bar} onChange={e=>setBar(Number(e.target.value))}/></label>
      <p>Import two bars in 4/4, snapped to sixteenth notes. Choose a monophonic melody; drum tracks are excluded. Uses pitch and timing, with the sandbox’s instrument and playback settings.</p>
      <button type="button" onClick={()=>{try{onChange(midiWindow(midi,track,bar),'midi-import');onTempo(midi.tempo);setMidi(null);}catch(error){onError(error instanceof Error?error.message:'Could not import this passage.');}}}>Use these two bars</button>
    </fieldset>}
  </section>;
}
