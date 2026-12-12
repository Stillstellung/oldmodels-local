'use client';

import styles from './stylegan-controls.module.css';

export type StyleganSettings = {
  mode: 'single' | 'mix' | 'blend';
  secondarySeed: string;
  mixScale: 'coarse' | 'middle' | 'fine';
  blendAmount: number;
  variation: number;
  customNoise: boolean;
  noiseSeed: string;
};

export const DEFAULT_STYLEGAN_SETTINGS: StyleganSettings = {
  mode: 'single', secondarySeed: '7', mixScale: 'middle', blendAmount: 0.5,
  variation: 0.7, customNoise: false, noiseSeed: '42',
};

const validSeed = (value: string) => /^\d+$/.test(value) && Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 4294967295;
const unitInterval = (value: number) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

/** Validate again when building the request; DOM bounds are only a convenience. */
export function styleganParameterOverrides(value: StyleganSettings) {
  if (!['single', 'mix', 'blend'].includes(value.mode) || !['coarse', 'middle', 'fine'].includes(value.mixScale) ||
      !unitInterval(value.variation) || !unitInterval(value.blendAmount) || typeof value.customNoise !== 'boolean' ||
      (value.mode !== 'single' && !validSeed(value.secondarySeed)) || (value.customNoise && !validSeed(value.noiseSeed))) return null;
  return {
    mode: value.mode, secondary_seed: validSeed(value.secondarySeed) ? Number(value.secondarySeed) : 7,
    mix_scale: value.mixScale, blend_amount: value.blendAmount, truncation_psi: value.variation,
    noise_seed: value.customNoise ? Number(value.noiseSeed) : null,
  };
}

export function StyleganControls({ value, onChange, disabled, subject = 'face' }: {
  value: StyleganSettings; onChange: (value: StyleganSettings) => void; disabled: boolean; subject?: 'face' | 'cat' | 'bedroom' | 'car';
}) {
  const secondaryInvalid = value.mode !== 'single' && !validSeed(value.secondarySeed);
  const noiseInvalid = value.customNoise && !validSeed(value.noiseSeed);
  return <fieldset className={styles.controls} disabled={disabled} aria-label="StyleGAN controls">
    <div className={styles.rangeRow}>
      <label htmlFor="stylegan-variation">Variation <output>{value.variation.toFixed(2)}</output></label>
      <input id="stylegan-variation" type="range" min="0" max="1" step="0.01" value={value.variation} onChange={event => onChange({ ...value, variation: Number(event.target.value) })} aria-describedby="stylegan-variation-help" />
      <p id="stylegan-variation-help">Lower values favor typical {subject}s; higher values allow more variety.</p>
    </div>
    <div className={styles.modes} role="group" aria-label="Generation mode">
      {(['single', 'mix', 'blend'] as const).map(mode => <button key={mode} type="button" aria-pressed={value.mode === mode} onClick={() => onChange({ ...value, mode })}>{mode === 'single' ? `Single ${subject}` : mode === 'mix' ? 'Mix styles' : `Blend ${subject}s`}</button>)}
    </div>
    <p className={styles.modeHelp}>{value.mode === 'single' ? `Use the primary seed above for one generated ${subject}.` : value.mode === 'mix' ? `Take one level of style from a second ${subject}.` : `Move between the primary and second ${subject}.`}</p>
    <div className={styles.fields}>
      <div><label htmlFor="stylegan-secondary-seed">Second {subject} seed</label><input id="stylegan-secondary-seed" inputMode="numeric" value={value.secondarySeed} disabled={value.mode === 'single'} aria-invalid={secondaryInvalid} onChange={event => onChange({ ...value, secondarySeed: event.target.value })} /></div>
      <div><label htmlFor="stylegan-mix-scale">Style to mix</label><select id="stylegan-mix-scale" value={value.mixScale} disabled={value.mode !== 'mix'} onChange={event => onChange({ ...value, mixScale: event.target.value as StyleganSettings['mixScale'] })}><option value="coarse">Coarse · {subject === 'face' ? 'pose' : 'composition'} and shape</option><option value="middle">Middle · {subject === 'face' ? 'facial features' : 'features and patterns'}</option><option value="fine">Fine · color and detail</option></select></div>
    </div>
    <div className={styles.rangeRow}>
      <label htmlFor="stylegan-blend">Blend toward second {subject} <output>{Math.round(value.blendAmount * 100)}%</output></label>
      <input id="stylegan-blend" type="range" min="0" max="1" step="0.01" value={value.blendAmount} disabled={value.mode !== 'blend'} onChange={event => onChange({ ...value, blendAmount: Number(event.target.value) })} />
    </div>
    <div className={styles.noise}>
      <label className={styles.check}><input id="stylegan-custom-noise" type="checkbox" checked={value.customNoise} onChange={event => onChange({ ...value, customNoise: event.target.checked })} /> Custom fine-detail noise</label>
      <label htmlFor="stylegan-noise-seed">Detail seed</label><input id="stylegan-noise-seed" inputMode="numeric" value={value.noiseSeed} disabled={!value.customNoise} aria-invalid={noiseInvalid} onChange={event => onChange({ ...value, noiseSeed: event.target.value })} />
      <p>Changes small details and surface textures. Unchecked uses the model’s saved noise.</p>
    </div>
    <p className={styles.validation} aria-live="polite">{secondaryInvalid || noiseInvalid ? 'Seeds must be whole numbers from 0 to 4294967295.' : 'Settings apply when you generate. Repeated GPU runs may differ slightly.'}</p>
  </fieldset>;
}
