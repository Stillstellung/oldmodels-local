'use client';

import { appUrl } from '../../lib/app-path';

import type { Model } from '../../../packages/contracts/generated/model';
import styles from './SourceImageChoices.module.css';

export type SourceImageChoice = Model['source_images'][number] & { alt?: string };
export type SourceImageChoicesProps = {
  sources: readonly SourceImageChoice[];
  selectedId: string | null;
  disabled?: boolean;
  onChange: (sourceImageId: string) => void;
  instanceId: string;
};

/** Controlled native radios: the parent retains selection across exhibit changes. */
export function SourceImageChoices({ sources, selectedId, disabled = false, onChange, instanceId }: SourceImageChoicesProps) {
  const legendId = `${instanceId}-source-legend`;
  return <fieldset className={styles.fieldset} disabled={disabled}>
    <legend id={legendId} className={styles.legend}>Source image</legend>
    <div className={styles.list} role="radiogroup" aria-labelledby={legendId}>
      {sources.length === 0 ? <p className={styles.empty}>No source images are available.</p> : sources.map(image => {
        const inputId = `${instanceId}-source-${image.source_image_id}`;
        return <label key={image.source_image_id} className={styles.option} htmlFor={inputId}>
          <input id={inputId} type="radio" name={`${instanceId}-source-image`} value={image.source_image_id}
            aria-label={image.label} checked={selectedId === image.source_image_id} onChange={() => onChange(image.source_image_id)} />
          {/* Curated same-origin photographs, displayed without color alterations. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className={styles.thumb} src={appUrl(image.thumbnail_url)} alt={image.alt ?? image.label} width={72} height={72} />
          <span className={styles.copy}><span className={styles.label}>{image.label}</span><span className={styles.rights}>{image.rights_note}</span></span>
        </label>;
      })}
    </div>
  </fieldset>;
}
