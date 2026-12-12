'use client';

import { useState } from 'react';
import { synthesizeEfrosLeung, synthesizeImageQuilting, type RgbaImage } from './local-synthesis';
import styles from './BrowserTextureRunner.module.css';

async function decodeToThumbnail(source: Blob | string, limit: number): Promise<RgbaImage> {
  const bitmap = typeof source === 'string'
    ? await fetch(source, { credentials: 'same-origin' }).then(r => { if (!r.ok) throw new Error('Could not read uploaded preview.'); return r.blob(); }).then(createImageBitmap)
    : await createImageBitmap(source);
  try {
    const scale = Math.min(1, limit / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(16, Math.round(bitmap.width * scale));
    const height = Math.max(16, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context is unavailable.');
    ctx.drawImage(bitmap, 0, 0, width, height);
    const img = ctx.getImageData(0, 0, width, height);
    return { width: img.width, height: img.height, data: img.data };
  } finally {
    bitmap.close();
  }
}

function rgbaToDataUrl(image: RgbaImage): string {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context is unavailable.');
  const data = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
  ctx.putImageData(data, 0, 0);
  return canvas.toDataURL('image/png');
}

export function BrowserTextureRunner({
  algorithm,
  uploadedPreviewUrl,
}: {
  algorithm: 'efros-leung' | 'image-quilting';
  uploadedPreviewUrl?: string | null;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [seedText, setSeedText] = useState('42');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [output, setOutput] = useState<{ dataUrl: string; elapsedMs: number; seed: number } | null>(null);

  const seed = Number(seedText);
  const seedValid = /^\d+$/.test(seedText) && Number.isInteger(seed) && seed >= 0 && seed <= 4294967295;
  const sourceInput = file ?? uploadedPreviewUrl ?? null;

  async function runLocal() {
    if (!sourceInput || !seedValid || running) return;
    setRunning(true);
    setError(null);
    // Yield a frame so the button updates before synchronous synthesis starts.
    await new Promise(resolve => requestAnimationFrame(resolve));
    try {
      const limit = algorithm === 'efros-leung' ? 48 : 64;
      const thumb = await decodeToThumbnail(sourceInput, limit);
      const started = performance.now();
      const result = algorithm === 'efros-leung'
        ? synthesizeEfrosLeung(thumb, { seed, outputSize: 128 })
        : synthesizeImageQuilting(thumb, { seed, outputSize: 128 });
      const elapsedMs = Math.round(performance.now() - started);
      setOutput({ dataUrl: rgbaToDataUrl(result), elapsedMs, seed });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Local synthesis failed.');
    } finally {
      setRunning(false);
    }
  }

  return (
    <section className={styles.box} aria-label="Browser texture synthesis">
      <h3 className={styles.heading}>Synthesize in your browser</h3>
      <div className={styles.body}>
        <p className={styles.note}>
          {algorithm === 'efros-leung'
            ? 'Runs the 1999 Efros–Leung 7×7 Gaussian neighborhood algorithm. Local files stay on this device.'
            : 'Runs the 2001 Efros–Freeman 16×16 patch quilting + minimum-error seam cut. Local files stay on this device.'}
        </p>
        <div className={styles.row}>
          <label className={styles.field}>
            Local texture sample
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              disabled={running}
              onChange={event => setFile(event.target.files?.[0] ?? null)}
            />
          </label>
          <label className={styles.field}>
            Seed
            <input
              inputMode="numeric"
              value={seedText}
              disabled={running}
              onChange={event => setSeedText(event.target.value)}
            />
          </label>
          <button
            type="button"
            className={styles.button}
            disabled={!sourceInput || !seedValid || running}
            onClick={() => void runLocal()}
          >
            {running ? 'Synthesizing…' : 'Synthesize locally'}
          </button>
        </div>
        {!file && uploadedPreviewUrl ? <p className={styles.note}>Using your uploaded texture sample above, or choose any local file.</p> : null}
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        {output ? (
          <div className={styles.result}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={output.dataUrl} alt={`Locally synthesized ${algorithm} texture`} width={128} height={128} />
            <div className={styles.meta}>
              <span>128 × 128 · seed {output.seed} · {output.elapsedMs} ms in browser</span>
              <a href={output.dataUrl} download={`oldmodels-${algorithm}-local-seed-${output.seed}.png`}>Download PNG</a>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
