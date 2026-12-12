'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { timelineModels } from './models';
import styles from './timeline.module.css';

export function MobileModelSelector({ selectedId, onSelect }: { selectedId: string; onSelect: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    };
    const desktop = window.matchMedia('(min-width: 701px)');
    const resize = (event: MediaQueryListEvent) => { if (event.matches) setOpen(false); };
    document.addEventListener('pointerdown', dismiss);
    desktop.addEventListener('change', resize);
    return () => { document.removeEventListener('pointerdown', dismiss); desktop.removeEventListener('change', resize); };
  }, [open]);

  return <div className={styles.mobileModelSelector} ref={container}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    onKeyDown={event => {
      if (event.key === 'Escape' && open) { setOpen(false); trigger.current?.focus(); event.stopPropagation(); }
    }}>
    <button type="button" className={styles.modelMenuButton} ref={trigger} aria-label="Choose model"
      aria-expanded={open} aria-controls={listId} onClick={() => setOpen(value => !value)}>
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M2 5h16M2 10h16M2 15h16" /></svg>
    </button>
    {open ? <div id={listId} className={styles.mobileModelList} role="group" aria-label="Choose sandbox model">
      {timelineModels.map(model => <button type="button" key={model.id} aria-current={model.id === selectedId ? 'true' : undefined}
        onClick={() => { setOpen(false); onSelect(model.id); }}>{model.name}</button>)}
    </div> : null}
  </div>;
}
