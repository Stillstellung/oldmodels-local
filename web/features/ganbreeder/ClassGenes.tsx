'use client';
import {useEffect, useRef, useState} from 'react';
import labels from '../biggan/imagenet-labels.json';
import {MAX_CLASSES, classProportions, type ClassGene} from './genetics';
import {CLASS_GROUPS, findClasses, setClassShare, toggleClass, type ClassGroup} from './class-browser';
import styles from './GanbreederControls.module.css';

export function ClassGenes({genes, onChange, automaticLabel}: {
  genes: ClassGene[] | null;
  onChange: (genes: ClassGene[] | null) => void;
  automaticLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState<ClassGroup>('all');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const browseRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const selected = new Set(genes?.map(gene => gene.class_id));
  const choices = findClasses(search, group, selected);
  const proportions = classProportions(genes ?? []);
  const full = selected.size >= MAX_CLASSES;

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousOverflow = document.body.style.overflow;
    dialog.showModal();
    document.body.style.overflow = 'hidden';
    return () => { dialog.close(); document.body.style.overflow = previousOverflow; };
  }, [open]);

  function browse() { setSearch(''); setGroup('all'); setOpen(true); }
  function choose(id: number) {
    if (!selected.has(id) && full) return;
    onChange(toggleClass(genes ?? [], id));
  }
  function filter(value: string, nextGroup: ClassGroup) {
    setSearch(value); setGroup(nextGroup);
    if (listRef.current) listRef.current.scrollTop = 0;
  }

  return <div className={styles.classEditor}>
    <div className={styles.classHeading}>
      <strong>Class mix{selected.size > 0 ? ` · ${selected.size}` : ''}</strong>
      {genes !== null && <button type="button" className={styles.textButton} onClick={() => onChange(null)}>{automaticLabel}</button>}
    </div>
    {genes?.length ? <>
      <p id="ganbreeder-class-help" className={styles.classHelp}>Set each class’s share. The others rebalance automatically.</p>
      <div className={styles.classRows}>{genes.map((gene, index) => {
        const percent = Number((proportions[index] * 100).toFixed(1));
        return <div className={styles.classRow} key={gene.class_id}>
          <label htmlFor={`ganbreeder-class-${gene.class_id}`}><span>{labels[gene.class_id]}</span><output>{percent}%</output></label>
          <div className={styles.classSlider}>
            <input id={`ganbreeder-class-${gene.class_id}`} aria-label={`Weight for ${labels[gene.class_id]}`} aria-valuetext={`${percent}% of the mix`} aria-describedby="ganbreeder-class-help" type="range" min="0" max="100" step=".1" value={percent} disabled={genes.length === 1} onChange={event => onChange(setClassShare(genes, gene.class_id, event.target.valueAsNumber))}/>
            <button type="button" className={styles.removeClass} aria-label={`Remove ${labels[gene.class_id]}`} onClick={() => choose(gene.class_id)}>×</button>
          </div>
        </div>;
      })}</div>
      {genes.length > 1 && <button type="button" className={styles.textButton} onClick={() => onChange(genes.map(gene => ({...gene, weight:100 / genes.length})))}>Equal weights</button>}
    </> : <p className={styles.classHelp}>{genes === null ? automaticLabel === 'Random mix' ? 'Choose any classes below, or generate with a random mix.' : 'Using the image classes inherited from your parents.' : 'Choose at least one class for your mix.'}</p>}
    <button type="button" className={styles.browseButton} ref={browseRef} onClick={browse} aria-haspopup="dialog"><span>Browse all 1,000 classes</span><span aria-hidden="true">＋</span></button>

    {open && <dialog ref={dialogRef} className={styles.classDialog} aria-labelledby="ganbreeder-browse-title" onClose={() => { setOpen(false); browseRef.current?.focus(); }} onClick={event => {
      if (event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) event.currentTarget.close();
    }}>
      <header className={styles.browserHeader}>
        <div className={styles.browserTitle}><h3 id="ganbreeder-browse-title">All 1,000 image classes</h3><button type="button" aria-label="Close class browser" onClick={() => dialogRef.current?.close()}>×</button></div>
        <label htmlFor="ganbreeder-class-search">Search all classes</label>
        <input autoFocus id="ganbreeder-class-search" type="search" placeholder="Dog, mushroom, castle…" value={search} onChange={event => filter(event.target.value, 'all')} onKeyDown={event => {
          // This dialog sits inside the generation form. Search must never submit it.
          if (event.key === 'Enter') event.preventDefault();
          if (event.key === 'ArrowDown') { event.preventDefault(); listRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(); }
        }}/>
        <div className={styles.categories} role="group" aria-label="Class categories">
          {CLASS_GROUPS.map(item => <button type="button" key={item.id} aria-pressed={group === item.id} onClick={() => filter('', item.id)}>{item.label}</button>)}
          <button type="button" aria-pressed={group === 'selected'} onClick={() => filter('', 'selected')}>In mix ({selected.size})</button>
        </div>
        <p className={styles.resultCount} role="status">{choices.length.toLocaleString('en-US')} {choices.length === 1 ? 'class' : 'classes'}{search ? ` matching “${search}”` : ''}</p>
      </header>
      <div ref={listRef} className={styles.classResults} aria-label="Available image classes">
        {choices.map(item => <button type="button" className={styles.classChoice} key={item.id} data-class-id={item.id} aria-pressed={selected.has(item.id)} aria-label={`${item.label}, class ${item.id}`} disabled={full && !selected.has(item.id)} onClick={() => choose(item.id)}><span>{item.label}</span><span aria-hidden="true">{selected.has(item.id) ? '✓' : '+'}</span></button>)}
        {choices.length === 0 && <p className={styles.noClasses}>{group === 'selected' ? 'No classes selected yet.' : 'No matching ImageNet classes. Try another name or browse a category.'}</p>}
      </div>
      <footer className={styles.browserFooter}>
        <p aria-live="polite">{selected.size} selected{full ? ` · ${MAX_CLASSES}-class mix is full` : ''}</p>
        <button type="button" className={styles.doneButton} onClick={() => dialogRef.current?.close()}>Done{selected.size ? ` · ${selected.size}` : ''}</button>
      </footer>
    </dialog>}
  </div>;
}
