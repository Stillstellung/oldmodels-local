'use client';
import { useRef, useState } from 'react';
import { audioRequest, type AudioReceipt, type NeuralAudioModel } from './inference';
import { artifact } from './media-client';
import { useMediaJob } from './useMediaJob';
import { MediaReceipt } from './MediaReceipt';
import styles from './audio.module.css';

export function NeuralAudioSandbox({model}:{model:NeuralAudioModel}) {
  const speech=model==='vits',music=model==='musicgen',sound=model==='audioldm';
  const profiles={
    vits:{title:'VITS',description:'English speech with the original 2021 LJ Speech voice. Adjust speaking speed and the variation in voice and timing.',source:'https://github.com/jaywalnut310/vits'},
    riffusion:{title:'Riffusion v1',description:'The original 2022 model generates a spectrogram from your prompt, then converts it into about five seconds of audio.',source:'https://huggingface.co/riffusion/riffusion-model-v1'},
    audioldm:{title:'AudioLDM',description:'Sound generation with the original February 2023 small model. Describe a sound, setting or sequence of events.',source:'https://github.com/haoheliu/AudioLDM'},
    musicgen:{title:'MusicGen Small',description:'The original 2023 small music model. Describe instruments, tempo and style.',source:'https://github.com/facebookresearch/audiocraft'},
  };
  const profile=profiles[model];
  const [text,setText]=useState(speech?'The old models are still here. Let us listen to what they can do.':sound?'Rain falling on a metal roof, with distant thunder':'A mellow jazz piano trio with upright bass and brushed drums');
  const [seed,setSeed]=useState('42'),[speed,setSpeed]=useState(1),[variation,setVariation]=useState(.667),[timing,setTiming]=useState(.8);
  const [steps,setSteps]=useState(sound?50:20),[guidance,setGuidance]=useState(sound?2.5:music?3:7.5);
  const {item,busy,elapsed,message,setMessage,canCancel,removing,remove,submit,enabled,reason}=useMediaJob<AudioReceipt>(model,'audio');
  const result=item?.receipt ? {
    receipt:item.receipt,wav:artifact(item,'master','audio/wav'),
    image:model==='riffusion'?artifact(item,'spectrogram','image/png'):undefined,
  }:null;
  const [duration,setDuration]=useState(5),[temperature,setTemperature]=useState(1);
  const audio=useRef<HTMLAudioElement>(null);
  async function generate(event:React.FormEvent) {
    event.preventDefault();
    let parameters;
    try {
      const resolvedSeed=seed.trim()===''?crypto.getRandomValues(new Uint32Array(1))[0]:Number(seed);
      parameters=audioRequest(speech?{model,text,seed:resolvedSeed,speed,variation,timing}:music?{model,text,seed:resolvedSeed,temperature,guidance,duration}:sound?{model,text,seed:resolvedSeed,steps,guidance,duration}:{model,text,seed:resolvedSeed,steps,guidance});
      setSeed(String(resolvedSeed));
    } catch(error) {setMessage(error instanceof Error?error.message:'Check your settings.');return;}
    audio.current?.pause();
    await submit(parameters);
  }
  const sliders=speech?[
    {id:'speed',label:'Speed',value:speed,change:setSpeed,min:.75,max:1.5,step:.05,help:'Higher values speak faster. Lower values speak more slowly.'},
    {id:'variation',label:'Voice variation',value:variation,change:setVariation,min:0,max:1,step:.001,help:'Controls variation in the generated speech. The speaker remains the same.'},
    {id:'timing',label:'Timing variation',value:timing,change:setTiming,min:0,max:1,step:.05,help:'Controls variation in how long individual sounds are held.'},
  ]:[{id:'guidance',label:'Prompt guidance',value:guidance,change:setGuidance,min:1,max:sound||music?10:15,step:.5,help:'Higher values follow the prompt more closely. They can also introduce artifacts.'}];
  return <>
    <section className={styles.sandbox} aria-labelledby="audio-model-title">
      <form className={styles.controls} onSubmit={generate}>
        <h1 id="audio-model-title">{profile.title}</h1>
        <p>{profile.description}</p>
        <p><a href={profile.source} target="_blank" rel="noreferrer">Original project ↗</a></p>
        <fieldset disabled={busy}>
          <label className={styles.field}>{speech?'Text to speak':'Your prompt'}<textarea rows={4} required maxLength={speech?200:300} value={text} onChange={e=>setText(e.target.value)}/></label>
          <p>{text.length} / {speech?200:300} characters{speech?' · English · one fixed voice':''}</p>
          <label className={styles.field}>Seed<input type="number" min="0" max="4294967295" step="1" inputMode="numeric" placeholder="Random" value={seed} onChange={e=>setSeed(e.target.value)}/></label>
          {sliders.map(s=><div key={s.id} className={styles.sliderField}>
            <label className={styles.field} htmlFor={`audio-${s.id}`}><span>{s.label}<output>{s.value}</output></span></label>
            <input id={`audio-${s.id}`} type="range" min={s.min} max={s.max} step={s.step} value={s.value} onChange={e=>s.change(Number(e.target.value))} aria-describedby={`audio-${s.id}-help`}/>
            <p id={`audio-${s.id}-help`}>{s.help}</p>
          </div>)}
          {!speech&&!music&&<label className={styles.field}>Steps<select value={steps} onChange={e=>setSteps(Number(e.target.value))}>{(sound?[20,50,100]:[10,20,30]).map(n=><option key={n} value={n}>{n}</option>)}</select></label>}
          {music&&<label className={styles.field} htmlFor="audio-temperature"><span>Variation <output>{temperature.toFixed(1)}</output></span><input id="audio-temperature" type="range" min=".1" max="1.5" step=".1" value={temperature} onChange={e=>setTemperature(Number(e.target.value))}/></label>}
          {(music||sound)&&<label className={styles.field}>Duration<select value={duration} onChange={e=>setDuration(Number(e.target.value))}><option value={5}>5 seconds</option><option value={10}>10 seconds</option></select></label>}
        </fieldset>
        <button className={styles.generate} type="submit" disabled={busy||removing||!enabled}>{busy?'Generating…':speech?'Generate speech':'Generate audio'}</button>
        {busy&&<div className={styles.actions}><button type="button" disabled={!canCancel} onClick={remove}>Cancel</button></div>}
        {!enabled&&<p>{reason}</p>}
        <p role="status" aria-live="polite" className={`${styles.status} ${busy?styles.busy:''}`}>{message}</p>
        {busy&&<p>{elapsed}s elapsed</p>}
      </form>
      <div className={styles.result} aria-busy={busy}>
        {result?<>
          <h2>Your audio</h2>
          {result.image&&<img className={styles.spectrogram} src={result.image} alt="Generated Riffusion spectrogram: time runs left to right, frequency from bottom to top."/>}
          {speech&&<blockquote className={styles.transcript}>{result.receipt.parameters.text}</blockquote>}
          <audio ref={audio} key={result.wav} controls preload="metadata" src={result.wav} aria-label="Generated audio playback"/>
          <p>{result.receipt.duration_seconds.toFixed(1)} seconds · {result.receipt.sample_rate/1000} kHz mono · seed {result.receipt.parameters.seed}</p>
          <div className={styles.actions}>
            <a href={result.wav} download={`${model}-${result.receipt.parameters.seed}.wav`}>Download WAV</a>
            {result.image&&<a href={result.image} download={`riffusion-${result.receipt.parameters.seed}.png`}>Download spectrogram</a>}
            <MediaReceipt receipt={result.receipt}/>
            <button type="button" disabled={busy||removing} aria-label="Delete audio generation" onClick={()=>{audio.current?.pause();void remove();}}>Delete from library</button>
          </div>
        </>:<div className={styles.empty}><p>Your audio will appear here.<br/>Playback starts when you press play.</p></div>}
      </div>
    </section>
    <p className={styles.notice}>Completed audio saves to your private media library. If you leave this page, check the library before submitting again.</p>
  </>;
}
