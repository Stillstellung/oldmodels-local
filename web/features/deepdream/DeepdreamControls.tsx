'use client';

import type { ReactNode } from 'react';
import manifest from '../../../public/sources/deepdream/networks.json';
import styles from './DeepdreamControls.module.css';

export type DeepdreamSettings = {
  networkId: string; layer: string; strength: number; iterations: string; octaves: number; scale: number; jitter: number;
};
const defaults = manifest.default_parameters;
export const DEFAULT_DEEPDREAM_SETTINGS: DeepdreamSettings = {
  networkId: defaults.network_id, layer: defaults.end_layer, strength: defaults.step_size,
  iterations: String(defaults.iterations_per_octave), octaves: defaults.octaves, scale: defaults.octave_scale, jitter: defaults.jitter,
};
type NetworkLimits = {max_iterations?: number; max_octaves?: number; default_iterations?: number; default_octaves?: number; supported_sizes?: number[]};
export function deepdreamNetworkLimits(id: string) {
  const network = manifest.networks.find(item => item.network_id === id) as (typeof manifest.networks[number] & NetworkLimits) | undefined;
  return {iterations:network?.max_iterations ?? 20,octaves:network?.max_octaves ?? 4,defaultIterations:network?.default_iterations,defaultOctaves:network?.default_octaves,sizes:network?.supported_sizes ?? [512,1024]};
}
const between = (value: number, low: number, high: number) => typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;
export function deepdreamParameterOverrides(value: DeepdreamSettings) {
  if (value.networkId !== 'bvlc-googlenet' && value.networkId !== 'places365-alexnet' && value.networkId !== 'places365-googlenet' && value.networkId !== 'bvlc-alexnet' && value.networkId !== 'places205-alexnet' && value.networkId !== 'imagenet-vgg16' && value.networkId !== 'imagenet-vgg19') return null;
  if (value.layer !== 'conv3' && value.layer !== 'conv4' && value.layer !== 'conv5' && value.layer !== 'inception_3b/output' && value.layer !== 'inception_4c/output' && value.layer !== 'inception_5a/output' && value.layer !== 'conv3_3' && value.layer !== 'conv4_3' && value.layer !== 'conv5_3' && value.layer !== 'conv3_4' && value.layer !== 'conv4_4' && value.layer !== 'conv5_4') return null;
  const network = manifest.networks.find(item => item.network_id === value.networkId);
  const limits = deepdreamNetworkLimits(value.networkId);
  if (!network || !network.layers.includes(value.layer) || !between(value.strength, .1, 3) ||
      !/^\d+$/.test(value.iterations) || !between(Number(value.iterations), 1, limits.iterations) || !Number.isInteger(Number(value.iterations)) ||
      !between(value.octaves, 1, limits.octaves) || !Number.isInteger(value.octaves) || !between(value.scale, 1.1, 1.8) ||
      !between(value.jitter, 0, 32) || !Number.isInteger(value.jitter)) return null;
  return { network_id: value.networkId, end_layer: value.layer, step_size: value.strength, iterations_per_octave: Number(value.iterations), octaves: value.octaves, octave_scale: value.scale, jitter: value.jitter } as const;
}

export function DeepdreamControls({ value, onChange, disabled, resolutionControl }: {
  value: DeepdreamSettings; onChange: (value: DeepdreamSettings) => void; disabled: boolean; resolutionControl?: ReactNode;
}) {
  const network = manifest.networks.find(item => item.network_id === value.networkId)!;
  const limits = deepdreamNetworkLimits(value.networkId);
  const validIterations = /^\d+$/.test(value.iterations) && Number.isInteger(Number(value.iterations)) && between(Number(value.iterations), 1, limits.iterations);
  return <fieldset className={styles.controls} disabled={disabled} aria-label="DeepDream controls">
    <div className={styles.fields}>
      <div><label htmlFor="deepdream-network">Network</label><select id="deepdream-network" value={value.networkId} onChange={event => { const next = manifest.networks.find(item => item.network_id === event.target.value); if (next) { const nextLimits=deepdreamNetworkLimits(next.network_id);onChange({ ...value, networkId: next.network_id, layer: next.default_layer,iterations:String(nextLimits.defaultIterations ?? Math.min(Number(value.iterations),nextLimits.iterations)),octaves:nextLimits.defaultOctaves ?? Math.min(value.octaves,nextLimits.octaves) }); } }}>{manifest.networks.map(item => <option key={item.network_id} value={item.network_id}>{item.label}{deepdreamNetworkLimits(item.network_id).sizes.every(size => size === 512) ? ' · 512 × 512 only' : ''}</option>)}</select></div>
      <div><label htmlFor="deepdream-layer">Pattern depth</label><select id="deepdream-layer" value={value.layer} onChange={event => onChange({ ...value, layer: event.target.value })}>{network.layers.map((layer, index) => <option key={layer} value={layer}>{['Early', 'Middle', 'Deep'][index]} · {layer}</option>)}</select></div>
    </div>
    <p>{network.network_id === 'bvlc-googlenet' ? 'The original 2015 DeepDream network, trained on ImageNet objects and animals.' : network.network_id === 'bvlc-alexnet' ? 'BVLC’s replication of the 2012 AlexNet architecture, trained on ImageNet objects and animals.' : network.network_id.startsWith('imagenet-vgg') ? 'A 2014 VGG network trained on ImageNet objects and animals, paired with the DeepDream algorithm.' : `Trained on ${network.network_id.startsWith('places205') ? '205' : '365'} scene categories. These ${network.year} weights are paired with the DeepDream algorithm.`}</p>
    <div className={styles.range}><label htmlFor="deepdream-strength">Strength <output>{value.strength.toFixed(1)}</output></label><input id="deepdream-strength" type="range" min="0.1" max="3" step="0.1" value={value.strength} onChange={event => onChange({ ...value, strength: Number(event.target.value) })} /><p>How strongly each step amplifies the patterns.</p></div>
    <div className={styles.fields}>
      <div><label htmlFor="deepdream-iterations">Iterations per scale</label><select id="deepdream-iterations" value={value.iterations} aria-invalid={!validIterations} onChange={event => onChange({ ...value, iterations: event.target.value })}>{Array.from({ length: limits.iterations }, (_, index) => index + 1).map(count => <option key={count} value={count}>{count}</option>)}</select></div>
      <div><label htmlFor="deepdream-octaves">Image scales</label><select id="deepdream-octaves" value={value.octaves} onChange={event => onChange({ ...value, octaves: Number(event.target.value) })}>{Array.from({length:limits.octaves},(_,index)=>index+1).map(count => <option key={count} value={count}>{count}</option>)}</select></div>
    </div>
    <div className={styles.range}><label htmlFor="deepdream-scale">Scale spacing <output>{value.scale.toFixed(1)}×</output></label><input id="deepdream-scale" type="range" min="1.1" max="1.8" step="0.1" value={value.scale} onChange={event => onChange({ ...value, scale: Number(event.target.value) })} /></div>
    <div className={styles.range}><label htmlFor="deepdream-jitter">Pattern jitter <output>{value.jitter} px</output></label><input id="deepdream-jitter" type="range" min="0" max="32" step="1" value={value.jitter} onChange={event => onChange({ ...value, jitter: Number(event.target.value) })} /><p>Randomly shifts the image by up to this many pixels between steps to reduce grid-like artifacts. Set to 0 to disable.</p></div>
    {resolutionControl}
    <p className={styles.validation} aria-live="polite">{validIterations ? 'More iterations and image scales take longer. Changes apply when you generate.' : `Use 1–${limits.iterations} whole iterations per scale.`}</p>
  </fieldset>;
}
