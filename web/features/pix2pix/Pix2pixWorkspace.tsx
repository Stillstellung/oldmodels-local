'use client';

import { useEffect, useState } from 'react';
import type { UploadedSourceImage } from '../generation/SourceUploadControls';
import { Pix2pixEditor } from './Pix2pixEditor';
import { Pix2pixSketch } from './Pix2pixSketch';
import styles from './Pix2pixEditor.module.css';

const MODES = [
  { id: 'facades', label: 'Buildings', presetId: 'facades-label2photo-256-eval-v1' },
  { id: 'cats', label: 'Cats', presetId: 'edges2cats-256-v1' },
  { id: 'shoes', label: 'Shoes', presetId: 'edges2shoes-256-v1' },
  { id: 'handbags', label: 'Handbags', presetId: 'edges2handbags-256-v1' },
] as const;
type Mode = typeof MODES[number]['id'];
type Draft = { source: UploadedSourceImage | null; pending: boolean };
export type Pix2pixSelection = Draft & { presetId: string; mode: Mode };
export const INITIAL_PIX2PIX_SELECTION: Pix2pixSelection = { mode: 'facades', presetId: MODES[0].presetId, source: null, pending: true };

export function Pix2pixWorkspace({ disabled, onSelectionChange, initialPresetId }: {
  initialPresetId?: string; disabled: boolean; onSelectionChange: (selection: Pix2pixSelection) => void;
}) {
  const [mode, setMode] = useState<Mode>(MODES.find(item => item.presetId === initialPresetId)?.id ?? 'facades');
  const [drafts, setDrafts] = useState<Record<Mode, Draft>>({ facades: { source: null, pending: true }, cats: { source: null, pending: true }, shoes: { source: null, pending: true }, handbags: { source: null, pending: true } });
  useEffect(() => {
    const selected = MODES.find(item => item.id === mode)!;
    onSelectionChange({ ...drafts[mode], mode, presetId: selected.presetId, pending: drafts[mode].pending || (mode !== 'facades' && !drafts[mode].source) });
  }, [mode, drafts, onSelectionChange]);
  function source(id: Mode, value: UploadedSourceImage | null) { setDrafts(current => current[id].source === value ? current : { ...current, [id]: { ...current[id], source: value } }); }
  function pending(id: Mode, value: boolean) {
    setDrafts(current => current[id].pending === value ? current : { ...current, [id]: { ...current[id], pending: value } });
    if (id === mode && value) onSelectionChange({ ...drafts[id], mode, presetId: MODES.find(item => item.id === mode)!.presetId, pending: true });
  }
  function select(next: Mode) {
    if (disabled) return;
    setMode(next);
    // Update the request binding in the same interaction as the visible canvas.
    const selected = MODES.find(item => item.id === next)!;
    onSelectionChange({ ...drafts[next], mode: next, presetId: selected.presetId, pending: drafts[next].pending || (next !== 'facades' && !drafts[next].source) });
  }
  return <div data-pix2pix-workspace>
    <div className={styles.modeChoices} role="group" aria-label="pix2pix image type">{MODES.map(item => <button type="button" key={item.id} aria-pressed={mode === item.id} disabled={disabled} onClick={() => select(item.id)}>{item.label}</button>)}</div>
    <div className={styles.modeEditors}>
      <div hidden={mode !== 'facades'} inert={mode !== 'facades'}><Pix2pixEditor disabled={disabled} onSourceChange={value => source('facades', value)} onPendingChange={value => pending('facades', value)} /></div>
      {MODES.filter(item => item.id !== 'facades').map(item => <div key={item.id} hidden={mode !== item.id} inert={mode !== item.id}><Pix2pixSketch active={mode === item.id} kind={item.id as 'cats' | 'shoes' | 'handbags'} disabled={disabled} onSourceChange={value => source(item.id, value)} onPendingChange={value => pending(item.id, value)} /></div>)}
    </div>
  </div>;
}
