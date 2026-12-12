'use client';

import { type ReactNode, useRef, useState } from 'react';
import { appPath } from '../../lib/app-path';
import * as vae from '../vae/decoder';
import * as draw from '../draw/decoder';
import styles from './BrowserDigitRunner.module.css';

const models = {
  'original-vae': {
    name: 'VAE', accession: 'vae-kingma-2014', decoder: vae,
    credit: '2014 MNIST decoder by D. P. Kingma', license: 'MIT',
  },
  draw: {
    name: 'DRAW', accession: 'draw-ericjang-2016', decoder: draw,
    credit: '2016 DRAW checkpoint by Eric Jang', license: 'Apache 2.0',
  },
};

type Props = { modelId: keyof typeof models; seed: number | null; seedValid: boolean; children: ReactNode };

export function BrowserDigitRunner({ modelId, seed, seedValid, children }: Props) {
  const model = models[modelId];
  const assetRoot = '/models/' + model.accession;
  const weights = useRef<Float32Array | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ seed: number; url: string } | null>(null);

  async function generate() {
    if (busy || !seedValid) return;
    setBusy(true);
    setError('');
    try {
      const actualSeed = seed ?? crypto.getRandomValues(new Uint32Array(1))[0];
      if (!weights.current) {
        const response = await fetch(appPath(assetRoot + '/decoder.f32'));
        if (!response.ok) throw new Error(`Could not load the ${model.name} weights. Try again.`);
        weights.current = await model.decoder.verifiedWeights(await response.arrayBuffer());
      }
      const pixels = model.decoder.decodeDigit(weights.current, actualSeed);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 28;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('This browser could not open a canvas.');
      const image = ctx.createImageData(28, 28);
      for (let i = 0; i < pixels.length; i++) {
        image.data.fill(pixels[i], i * 4, i * 4 + 3);
        image.data[i * 4 + 3] = 255;
      }
      ctx.putImageData(image, 0, 0);
      setResult({ seed: actualSeed, url: canvas.toDataURL('image/png') });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not generate the digit.');
    } finally {
      setBusy(false);
    }
  }

  return <section className={styles.panel} aria-label={`Browser ${model.name}`}>
    <h3>Generate in your browser</h3>
    <p>No sign-in or credits required.</p>
    {children}
    <button type="button" onClick={generate} disabled={busy || !seedValid}>
      {busy ? 'Generating…' : 'Generate digit locally'}
    </button>
    {error && <p role="alert">{error}</p>}
    <div aria-live="polite">{result && <figure>
      <img src={result.url} alt={`${model.name} digit for seed ${result.seed}`} width="28" height="28" />
      <figcaption>28 × 28 · Seed {result.seed} · <a href={result.url} download={`${model.name.toLowerCase()}-seed-${result.seed}.png`}>Download PNG</a></figcaption>
    </figure>}</div>
    <small>{model.credit} · <a href={appPath(assetRoot + '/LICENSE.txt')}>{model.license} license</a></small>
  </section>;
}
