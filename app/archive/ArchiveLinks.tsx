import { appPath } from '../../web/lib/app-path';
import { localGuide } from '../../web/lib/local-guide';
import styles from './image/essay.module.css';

type Medium = 'audio' | 'video';

export function TimelineNav({ current }: { current: 'image' | Medium }) {
  return <nav aria-label="Timeline medium" className={styles.mediaNav}>
    {(['image', 'audio', 'video'] as const).map(medium =>
      <a key={medium} href={appPath(`/archive/${medium}`)} aria-current={current === medium ? 'page' : undefined}>
        {medium === 'image' ? 'Image' : medium === 'audio' ? 'Audio' : 'Video'}
      </a>
    )}
  </nav>;
}

export function MediaNotice({ medium }: { medium: Medium }) {
  const enabled = process.env.OLD_MODELS_MEDIA_ENABLED === '1';
  return <div className={styles.localGuide}>
    <p>
      {medium === 'audio'
        ? 'Old Models Local runs MusicVAE, VITS, Riffusion, AudioLDM and MusicGen Small on Apple silicon.'
        : 'Old Models Local runs ModelScope and Text2Video-Zero on Apple silicon.'}
      {!enabled && ` Hosted ${medium} generation is currently unavailable.`}
    </p>
    <div>
      {enabled && <a href={appPath(`/${medium}`)}>Explore {medium} ↗</a>}
      <a href={localGuide(medium)}>Run locally ↗</a>
    </div>
  </div>;
}

export function ModelAccess({ medium, model }: {
  medium: Medium;
  model: { id: string; name: string; status: 'prototype' | 'planned' | 'missing' };
}) {
  if (model.status === 'missing') return 'Original checkpoint not located';
  if (model.status !== 'prototype') return 'Planned';
  const configured = process.env.OLD_MODELS_MEDIA_ENABLED === '1' &&
    process.env.OLD_MODELS_MEDIA_MODELS?.split(',').includes(model.id);
  if (!configured && model.id === 'cogvideo') return 'Requires a separate NVIDIA A100 setup';
  const label = configured ? 'Open controls' : 'Run locally';
  return <a className={styles.sandboxLink} aria-label={`${label} · ${model.name}`}
    href={configured ? appPath(`/${medium}?model=${model.id}`) : localGuide(medium)}>
    {label} <span aria-hidden="true">↗</span>
  </a>;
}
