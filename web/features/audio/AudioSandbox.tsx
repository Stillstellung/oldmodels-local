'use client';
import { useEffect, useRef, useState } from 'react';
import assets from '../../../config/audio-assets.json';
import {mediaRequest,type MediaItem} from './media-client';
import {appPath} from '../../lib/app-path';
import { MUSICVAE_ID, MUSICVAE_RUNTIME, PLAYBACK_ID, DEFAULT_PLAYBACK, melodyFrom, melodyMidi, melodyWav, noteName, playbackFrom, recipeFrom, validParameters, type AudioRecipe, type Melody, type Playback } from './music';
import { MelodyEditor, EMPTY_MELODY } from './MelodyEditor';
import { BlendPad } from './BlendPad';
import styles from './audio.module.css';

type Result = {sequence:string; recipe: AudioRecipe; wav: string; midi: string; json: string};
function release(result: Result | null) { if (result) [result.wav,result.midi,result.json,result.sequence].forEach(URL.revokeObjectURL); }

export function AudioSandbox() {
  const [installed,setInstalled]=useState<boolean|null>(null);
  const [saving,setSaving]=useState(false),[saved,setSaved]=useState(false);
  const savePending=useRef(false);
  useEffect(()=>{
    const c=new AbortController();
    fetch(appPath('/audio/checkpoints/mel_2bar_small/group1-shard1of5'),{method:'HEAD',signal:c.signal,redirect:'error'})
      .then(r=>setInstalled(r.ok)).catch(()=>{if(!c.signal.aborted)setInstalled(false);});
    return ()=>c.abort();
  },[]);
  const [seed,setSeed] = useState('42'), [temperature,setTemperature] = useState(.5), [tempo,setTempo] = useState(120);
  const [busy,setBusy] = useState(false), [message,setMessage] = useState(''), [result,setResult] = useState<Result|null>(null);
  const [playback,setPlayback]=useState<Playback>({...DEFAULT_PLAYBACK}),[strength,setStrength]=useState(.3);
  const [corners,setCorners]=useState<(Melody|null)[]>([null,null,null,null]),[pad,setPad]=useState({x:.5,y:.5});
  const worker = useRef<Worker|null>(null), timeout = useRef<ReturnType<typeof setTimeout>|null>(null), currentResult = useRef<Result|null>(null), active = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null), file = useRef<HTMLInputElement>(null), audio = useRef<HTMLAudioElement>(null);
  useEffect(() => () => { worker.current?.terminate(); if (timeout.current) clearTimeout(timeout.current); release(currentResult.current); },[]);

  function settle() { if (timeout.current) clearTimeout(timeout.current); timeout.current = null; active.current = false; setBusy(false); }
  function install(recipe: AudioRecipe) {
    const settings=playbackFrom(recipe.playback_settings);
    const wav = URL.createObjectURL(new Blob([melodyWav(recipe.sequence,recipe.parameters.tempo,settings)],{type:'audio/wav'}));
    const midi = URL.createObjectURL(new Blob([melodyMidi(recipe.sequence,recipe.parameters.tempo,settings)],{type:'audio/midi'}));
    const json = URL.createObjectURL(new Blob([JSON.stringify(recipe,null,2)],{type:'application/json'}));
    audio.current?.pause(); release(currentResult.current);
    const sequence=URL.createObjectURL(new Blob([JSON.stringify(recipe.sequence,null,2)],{type:'application/json'}));
    setSaved(false);
    const next = {recipe,wav,midi,json,sequence}; currentResult.current = next; setResult(next);
  }
  async function saveMelody() {
    if (!result || savePending.current || saved) return;
    const {recipe}=result;
    savePending.current=true;
    setSaving(true);
    try {
      const notes=recipe.sequence.notes.map(n=>({pitch:n.pitch,start:n.quantizedStartStep,end:n.quantizedEndStep}));
      const item=await mediaRequest<MediaItem>('POST',undefined,{model:'musicvae',seed:recipe.parameters.seed,tempo:recipe.parameters.tempo,notes,recipe});
      if (currentResult.current!==result) return;
      setSaved(true);
      setMessage(item.status==='completed'?'Melody saved to your media library.':'Check your media library for the saved melody.');
    } catch(error) {
      setMessage(error instanceof Error?error.message:'Could not save this melody.');
    } finally {setSaving(false); savePending.current=false;}
  }
  function cancel() {
    worker.current?.terminate(); worker.current = null; settle(); setMessage('Generation cancelled.');
  }
  function generate(event?: React.FormEvent,operation='sample') {
    event?.preventDefault(); if (active.current || !installed) return;
    const resolvedSeed = seed.trim() === '' ? crypto.getRandomValues(new Uint32Array(1))[0] : Number(seed);
    const parameters = {seed:resolvedSeed,temperature,tempo};
    if (!validParameters(parameters)) { setMessage('Use a whole-number seed from 0 to 4294967295.'); return; }
    setSeed(String(resolvedSeed)); active.current = true; setBusy(true); setMessage('Starting MusicVAE…');
    try {
      const w = worker.current ?? new Worker(appPath('/audio/musicvae-worker.js'));
      worker.current = w;
      w.onmessage = ({data}) => {
        if (worker.current !== w || !active.current) return;
        if (data.type === 'status') { setMessage(data.message); return; }
        if (data.type === 'error') { settle(); setMessage(data.message); return; }
        if (data.type !== 'result') return;
        try {
          if(operation==='corners') {
            if(!Array.isArray(data.sequences)||data.sequences.length!==4)throw Error('Invalid corners');
            setCorners(data.sequences.map(melodyFrom));setMessage('Four corner melodies ready.');settle();return;
          }
          const recipe: AudioRecipe = {version:1,model_id:MUSICVAE_ID,runtime_id:MUSICVAE_RUNTIME,parameters,
            sequence:melodyFrom(data.sequence),created_at:new Date().toISOString(),playback:PLAYBACK_ID,playback_settings:playback,operation,
            transformation:operation==='variation'&&currentResult.current?{type:'variation',strength,source:currentResult.current.recipe.sequence}:operation==='blend'?{type:'blend',...pad,corners:corners.map(melodyFrom)}:undefined};
          install(recipe); setMessage(recipe.sequence.notes.length ? 'Melody ready.' : 'This seed produced a rest. Try another seed.');
        } catch { setMessage('The model returned an invalid melody. Try again.'); }
        settle();
      };
      w.onerror = () => { if (worker.current !== w) return; w.terminate(); worker.current = null; settle(); setMessage('The audio model could not load. Reload this page and try again.'); };
      timeout.current = setTimeout(() => {
        if (worker.current !== w) return;
        w.terminate(); worker.current = null; settle(); setMessage('Generation took too long and was stopped. Try again on a faster device.');
      },90000);
      w.postMessage({...parameters,files:assets.files.filter(f=>f.path.includes("/checkpoints/")),operation,sequence:currentResult.current?.recipe.sequence,strength,corners,x:pad.x,y:pad.y});
    } catch { worker.current?.terminate(); worker.current = null; settle(); setMessage('This browser could not start the audio worker.'); }
  }
  async function importRecipe(selected: File) {
    if (active.current) return;
    try {
      if (selected.size > 32768) throw Error('Choose a recipe smaller than 32 KB.');
      const recipe = recipeFrom(JSON.parse(await selected.text()));
      if (active.current) return;
      install(recipe);setPlayback(playbackFrom(recipe.playback_settings));setSeed(String(recipe.parameters.seed));setTemperature(recipe.parameters.temperature);setTempo(recipe.parameters.tempo);setMessage('Saved melody loaded.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'This recipe could not be read.'); }
  }
  function edit(sequence:Melody,operation='edited') {
    const previous=currentResult.current?.recipe;
    install({version:1,model_id:MUSICVAE_ID,runtime_id:MUSICVAE_RUNTIME,parameters:previous?.parameters??{seed:42,temperature,tempo},sequence,created_at:new Date().toISOString(),playback:PLAYBACK_ID,playback_settings:playback,operation});
    setMessage('Melody updated.');
  }
  function changePlayback(next:Playback) {
    setPlayback(next);
    if(currentResult.current)install({...currentResult.current.recipe,playback:PLAYBACK_ID,playback_settings:next});
  }
  function changeTempo(next:number) {
    setTempo(next);
    if(Number.isInteger(next)&&next>=60&&next<=180&&currentResult.current)install({...currentResult.current.recipe,parameters:{...currentResult.current.recipe.parameters,tempo:next}});
  }
  const notes = result?.recipe.sequence.notes ?? [];
  const low = Math.min(48,...notes.map(n=>n.pitch))-1, high = Math.max(72,...notes.map(n=>n.pitch))+1;
  const row = 180 / (high-low+1);
  return <>
    <section className={styles.sandbox} aria-labelledby="audio-model-title">
      <form className={styles.controls} onSubmit={generate}>
        <h1 ref={heading} tabIndex={-1} id="audio-model-title">MusicVAE</h1>
        <p>MusicVAE composes two bars of notes. A separate synthesizer plays them on your device.</p>
        <p><a href="https://magenta.tensorflow.org/music-vae" target="_blank" rel="noreferrer">Original project ↗</a></p>
        <fieldset disabled={busy}>
          <label className={styles.field}>Seed <input inputMode="numeric" type="number" min="0" max="4294967295" step="1" value={seed} placeholder="Random" onChange={e=>setSeed(e.target.value)} /></label>
          <label className={styles.field} htmlFor="audio-temperature"><span>Temperature <output>{temperature.toFixed(1)}</output></span><input id="audio-temperature" aria-describedby="audio-temperature-help" type="range" min=".1" max="1.5" step=".1" value={temperature} onChange={e=>setTemperature(Number(e.target.value))} /></label>
          <p id="audio-temperature-help">Higher temperatures make note choices less predictable.</p>
          <label className={styles.field}>Tempo (BPM)<input type="number" min="60" max="180" step="1" required value={tempo} onChange={e=>changeTempo(Number(e.target.value))} /></label>
          <label className={styles.field} htmlFor="variation-strength"><span>Variation strength<output>{Math.round(strength*100)}%</output></span><input id="variation-strength" type="range" min="0" max="1" step=".01" value={strength} onChange={e=>setStrength(Number(e.target.value))}/></label>
          <p>Low values stay closer to the current melody; high values explore farther away. Temperature still affects decoding.</p>
        </fieldset>
        {!installed&&<p>{installed===null?'Checking the local checkpoint…':'MusicVAE weights are missing. You can still draw, import and play melodies.'}</p>}
        <button className={styles.generate} disabled={busy||!installed} type="submit">{busy ? 'Generating melody…' : 'Generate melody'}</button>
        <div className={styles.actions}>
          {busy ? <button type="button" onClick={cancel}>Cancel</button> : <button type="button" onClick={()=>file.current?.click()}>Open saved recipe</button>}
          <button type="button" disabled={busy||!installed||!result?.recipe.sequence.notes.length} onClick={()=>generate(undefined,'variation')}>Make variation</button>
          <input ref={file} type="file" accept="application/json,.json" hidden aria-label="Open saved audio recipe" onChange={e=>{const selected=e.target.files?.[0];e.target.value='';if(selected) void importRecipe(selected);}} />
        </div>
        <p className={`${styles.status} ${busy ? styles.busy : ''}`} role="status" aria-live="polite">{message}</p>
        <fieldset disabled={busy}>
          <legend>Playback</legend>
          <label className={styles.field}>Instrument<select value={playback.instrument} onChange={e=>changePlayback({...playback,instrument:e.target.value as Playback['instrument']})}><option value="soft">Soft synth</option><option value="piano">Simple piano</option><option value="organ">Organ</option><option value="pluck">Plucked strings</option></select></label>
          <label className={styles.field}>Transpose (semitones)<select value={playback.transpose} onChange={e=>changePlayback({...playback,transpose:Number(e.target.value)})}>{Array.from({length:25},(_,i)=>i-12).map(n=><option key={n} value={n}>{n>0?'+':''}{n}</option>)}</select></label>
          <label className={styles.field} htmlFor="audio-swing"><span>Swing<output>{Math.round(playback.swing*100)}%</output></span><input id="audio-swing" type="range" min="0" max=".5" step=".01" value={playback.swing} onChange={e=>changePlayback({...playback,swing:Number(e.target.value)})}/></label>
          <p>Delays off-beat eighth notes. Playback, WAV and MIDI use these settings; the editable notes stay unchanged.</p>
          <label className={styles.check}><input type="checkbox" checked={playback.loop} onChange={e=>changePlayback({...playback,loop:e.target.checked})}/>Loop playback</label>
        </fieldset>
        <BlendPad corners={corners} x={pad.x} y={pad.y} onPosition={(x,y)=>setPad({x,y})} disabled={busy||!installed} hasCurrent={Boolean(result?.recipe.sequence.notes.length)}
          onSet={i=>{if(result)setCorners(c=>c.map((v,index)=>index===i?result.recipe.sequence:v));}}
          onLoad={i=>{if(corners[i])edit(corners[i],'loaded-corner');}}
          onGenerate={()=>generate(undefined,'corners')} onBlend={()=>generate(undefined,'blend')}/>
      </form>
      <div className={styles.result} aria-busy={busy}>
        {result ? <>
          <h2>Your melody</h2>
          <svg className={styles.piano} viewBox="0 0 512 180" role="img" aria-label={`Piano roll: ${notes.length} notes across two bars. Note list below.`}>
            {Array.from({length:9},(_,i)=><line key={i} x1={i*64} x2={i*64} y1={0} y2={180} stroke={i%4===0?'#aaa':'#eee'} />)}
            {notes.map((n,i)=><rect key={i} x={n.quantizedStartStep*16} y={(high-n.pitch)*row} width={(n.quantizedEndStep-n.quantizedStartStep)*16-1} height={Math.max(2,row-1)} fill="#333"><title>{noteName(n.pitch)}</title></rect>)}
          </svg>
          <audio ref={audio} key={result.wav} controls loop={playback.loop} preload="metadata" src={result.wav} aria-label="Generated melody playback" />
          <p>Two bars · {result.recipe.parameters.tempo} BPM · {result.recipe.operation==='edited'?'edited notes':result.recipe.operation==='midi-import'?'imported MIDI':`seed ${result.recipe.parameters.seed}`}<br />Simple synth playback · 22.05 kHz mono WAV</p>
          <div className={styles.actions}>
            <button type="button" disabled={busy||saving||saved||notes.length===0} onClick={saveMelody}>{saving?'Saving…':saved?'Saved':'Save to my media'}</button>
            <a href={result.sequence} download={`musicvae-${result.recipe.parameters.seed}.notes.json`}>Download NoteSequence</a>
            <a href={result.midi} download={`musicvae-${result.recipe.parameters.seed}.mid`}>Download MIDI</a>
            <a href={result.wav} download={`musicvae-${result.recipe.parameters.seed}.wav`}>Download WAV</a>
            <a href={result.json} download={`musicvae-${result.recipe.parameters.seed}.json`}>Download recipe</a>
            <button type="button" aria-label="Clear melody from editor" onClick={()=>{audio.current?.pause();release(currentResult.current);currentResult.current=null;setResult(null);setMessage('Editor cleared. Saved copies remain in My media.');}}>Clear</button>
          </div>
          <details><summary>Notes</summary><table className={styles.notes}><thead><tr><th>Pitch</th><th>Beat</th><th>Length</th></tr></thead><tbody>{notes.map((n,i)=><tr key={i}><td>{noteName(n.pitch)}</td><td>{n.quantizedStartStep/4+1}</td><td>{(n.quantizedEndStep-n.quantizedStartStep)/4}</td></tr>)}</tbody></table></details>
        </> : <div className={styles.empty}><p>Generate, draw or import a melody.<br />Playback starts when you press play.</p></div>}
        <MelodyEditor sequence={result?.recipe.sequence??EMPTY_MELODY} disabled={busy} onChange={edit} onTempo={changeTempo} onError={setMessage}/>
      </div>
    </section>
    <p className={styles.notice}>MusicVAE runs in your browser. The first generation loads about 19 MB. Notes stay on this page until you save or download them.</p>
  </>;
}
