'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useGenerationAccess } from '../accounts/GenerationAccess';
import { createHttpClient, type Model, type Run, type RunRequest } from '../../lib/client';
import { createSessionBootstrap } from '../../lib/session-bootstrap';
import { createRunPoller } from '../../lib/run-poller';
import { subscribeAccountSessionChanged } from '../../lib/account-session-events';
import { appPath, appUrl } from '../../lib/app-path';
import styles from './LiveCompare.module.css';

const TERMINAL = new Set<Run['status']>(['succeeded', 'rejected', 'failed', 'cancelled', 'expired']);
const MAX_MODELS = 4;

type SlotState = {
  model: Model;
  phase: 'waiting' | 'submitting' | 'running' | 'done' | 'error' | 'cancelled';
  run: Run | null;
  error: string | null;
};

function defaultSelection(models: Model[]): string[] {
  if (models.length <= 3) return models.map(m => m.model_id);
  return [models[0].model_id, models[Math.floor(models.length / 2)].model_id, models[models.length - 1].model_id];
}

function textPresetFor(model: Model) {
  return model.presets.find(p => !('image_mode' in p.parameters)) ?? model.presets[0] ?? null;
}

export function LiveCompare() {
  const canGenerate = useGenerationAccess();
  const [models, setModels] = useState<Model[]>([]);
  const [loading, setLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [prompt, setPrompt] = useState('A red chair in an empty room');
  const [seedText, setSeedText] = useState('42');
  const [slots, setSlots] = useState<SlotState[]>([]);
  const [busy, setBusy] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const sessionRef = useRef<ReturnType<typeof createSessionBootstrap> | null>(null);
  const activePollerRef = useRef<ReturnType<typeof createRunPoller> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const batchEpochRef = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    const client = createHttpClient({ csrfToken: () => null });
    void client.listModels(controller.signal).then(catalog => {
      if (controller.signal.aborted) return;
      const comparable = catalog
        .filter(m => m.availability === 'runnable' && m.input_kind === 'text' && Boolean(m.accession_id && m.runtime_id && textPresetFor(m)))
        .sort((a, b) => a.project_year - b.project_year || a.name.localeCompare(b.name));
      setModels(comparable);
      setSelectedIds(defaultSelection(comparable));
      setLoading(false);
    }).catch(cause => {
      if (!controller.signal.aborted) {
        setCatalogError(cause instanceof Error ? cause.message : 'Could not load runnable models.');
        setLoading(false);
      }
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const session = createSessionBootstrap();
    sessionRef.current = session;
    const unsubscribe = subscribeAccountSessionChanged(detail => {
      session.reset();
      if (!detail.identityChanged) return;
      batchEpochRef.current += 1;
      activePollerRef.current?.stop();
      abortRef.current?.abort();
      setBusy(false);
      setSlots([]);
      setGlobalError(null);
    });
    return () => {
      batchEpochRef.current += 1;
      activePollerRef.current?.dispose();
      abortRef.current?.abort();
      session.dispose();
      unsubscribe();
    };
  }, []);

  const selectedModels = useMemo(
    () => models.filter(m => selectedIds.includes(m.model_id)),
    [models, selectedIds],
  );

  const seed = seedText.trim() === '' ? null : Number(seedText);
  const seedValid = seed === null || (/^\d+$/.test(seedText) && Number.isInteger(seed) && seed >= 0 && seed <= 4294967295);
  const maxChars = selectedModels.reduce((min, m) => Math.min(min, m.prompt_limits?.max_characters ?? 500), 500);
  const promptValid = /\S/.test(prompt) && Array.from(prompt).length <= maxChars;
  const canStart = canGenerate && !busy && selectedModels.length >= 2 && selectedModels.length <= MAX_MODELS && promptValid && seedValid;

  function toggleModel(id: string) {
    setSelectedIds(current => {
      if (current.includes(id)) return current.filter(item => item !== id);
      if (current.length >= MAX_MODELS) return current;
      return [...current, id];
    });
  }

  function stopComparison() {
    batchEpochRef.current += 1;
    activePollerRef.current?.stop();
    abortRef.current?.abort();
    setBusy(false);
    setSlots(current => current.map(slot => (
      slot.phase === 'waiting' || slot.phase === 'submitting' || slot.phase === 'running'
        ? { ...slot, phase: 'cancelled' }
        : slot
    )));
  }

  async function runOne(
    model: Model,
    resolvedSeed: number,
    epoch: number,
    client: ReturnType<typeof createHttpClient>,
    signal: AbortSignal,
  ): Promise<void> {
    const preset = textPresetFor(model);
    if (!preset || !model.accession_id || !model.runtime_id) {
      setSlots(current => current.map(s => s.model.model_id === model.model_id ? { ...s, phase: 'error', error: 'Model preset unavailable.' } : s));
      return;
    }
    setSlots(current => current.map(s => s.model.model_id === model.model_id ? { ...s, phase: 'submitting', error: null } : s));
    const request: RunRequest = {
      contract_version: '0.1.0',
      model_id: model.model_id,
      accession_id: model.accession_id,
      runtime_id: model.runtime_id,
      preset_id: preset.preset_id,
      parameters: structuredClone(preset.parameters),
      seed: resolvedSeed,
      input: { kind: 'text', prompt },
    };
    try {
      const created = await client.createRun(request, crypto.randomUUID(), signal);
      if (batchEpochRef.current !== epoch) return;
      if (TERMINAL.has(created.status)) {
        setSlots(current => current.map(s => s.model.model_id === model.model_id ? { ...s, phase: created.status === 'succeeded' ? 'done' : 'error', run: created, error: created.error?.message ?? null } : s));
        return;
      }
      setSlots(current => current.map(s => s.model.model_id === model.model_id ? { ...s, phase: 'running', run: created } : s));
      await new Promise<void>(resolve => {
        activePollerRef.current?.dispose();
        const poller = createRunPoller({
          client,
          onRun: next => {
            if (batchEpochRef.current !== epoch) { poller.stop(); resolve(); return; }
            const done = TERMINAL.has(next.status);
            setSlots(current => current.map(s => s.model.model_id === model.model_id ? {
              ...s,
              phase: done ? (next.status === 'succeeded' ? 'done' : 'error') : 'running',
              run: next,
              error: next.error?.message ?? null,
            } : s));
            if (done) resolve();
          },
          onError: cause => {
            if (batchEpochRef.current === epoch) {
              setSlots(current => current.map(s => s.model.model_id === model.model_id ? {
                ...s,
                phase: 'error',
                error: cause instanceof Error ? cause.message : 'Status polling stopped.',
              } : s));
            }
            resolve();
          },
        });
        activePollerRef.current = poller;
        poller.start(created.run_id);
      });
    } catch (cause) {
      if (batchEpochRef.current !== epoch || signal.aborted) return;
      setSlots(current => current.map(s => s.model.model_id === model.model_id ? {
        ...s,
        phase: 'error',
        error: cause instanceof Error ? cause.message : 'Could not start run.',
      } : s));
    }
  }

  async function startComparison(event: React.FormEvent) {
    event.preventDefault();
    if (!canStart) return;
    const session = sessionRef.current;
    if (!session) return;
    const epoch = ++batchEpochRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setGlobalError(null);
    const resolvedSeed = seed ?? crypto.getRandomValues(new Uint32Array(1))[0];
    if (seed === null) setSeedText(String(resolvedSeed));
    const initial: SlotState[] = selectedModels.map(model => ({ model, phase: 'waiting', run: null, error: null }));
    setSlots(initial);

    try {
      await session.ensureReady();
      if (batchEpochRef.current !== epoch) return;
      const client = createHttpClient({ csrfToken: session.getToken });
      // Execute sequentially to respect the single-active-run per-user concurrency bound.
      for (const model of selectedModels) {
        if (batchEpochRef.current !== epoch || controller.signal.aborted) break;
        await runOne(model, resolvedSeed, epoch, client, controller.signal);
      }
    } catch (cause) {
      if (batchEpochRef.current === epoch) {
        setGlobalError(cause instanceof Error ? cause.message : 'Comparison could not start.');
      }
    } finally {
      if (batchEpochRef.current === epoch) setBusy(false);
    }
  }

  return (
    <section className={styles.page} aria-labelledby="compare-heading">
      <header className={styles.header}>
        <p className={styles.eyebrow}>Side-by-side exhibit</p>
        <h1 id="compare-heading">Compare across eras</h1>
        <p className={styles.lead}>
          Run one prompt and seed across 2 to {MAX_MODELS} historical text-to-image models.
          Models run sequentially within your account&apos;s normal credit and queue allowance.
        </p>
      </header>

      {loading ? <p className={styles.status} role="status">Loading available models…</p> : null}
      {catalogError ? <p className={styles.error} role="alert">{catalogError}</p> : null}
      {!loading && !catalogError && models.length < 2 ? (
        <p className={styles.status}>
          At least two live text-to-image models are required for side-by-side comparison.{' '}
          <a href={appPath('/')}>Return to the sandbox</a>.
        </p>
      ) : null}

      {models.length >= 2 ? (
        <form className={styles.form} onSubmit={startComparison}>
          <fieldset className={styles.fieldset} disabled={busy}>
            <legend>Choose 2–{MAX_MODELS} models ({selectedIds.length} selected)</legend>
            <div className={styles.modelChoices}>
              {models.map(model => {
                const checked = selectedIds.includes(model.model_id);
                const disabled = !checked && selectedIds.length >= MAX_MODELS;
                return (
                  <label key={model.model_id} className={styles.choice}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy || disabled}
                      onChange={() => toggleModel(model.model_id)}
                    />
                    <span>{model.name}</span>
                    <small>{model.project_year}</small>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <div className={styles.inputs}>
            <div className={styles.field}>
              <label htmlFor="compare-prompt">Shared prompt</label>
              <textarea
                id="compare-prompt"
                rows={2}
                maxLength={maxChars}
                value={prompt}
                disabled={busy}
                onChange={event => setPrompt(event.target.value)}
                placeholder="Describe an image to compare across eras…"
              />
            </div>
            <div className={styles.field}>
              <label htmlFor="compare-seed">Shared seed</label>
              <input
                id="compare-seed"
                inputMode="numeric"
                value={seedText}
                disabled={busy}
                onChange={event => setSeedText(event.target.value)}
                placeholder="Random"
              />
            </div>
          </div>

          {!seedValid ? <p className={styles.error}>Use a whole number from 0 to 4294967295.</p> : null}
          {!promptValid && prompt ? <p className={styles.error}>Use a prompt of 1–{maxChars} characters.</p> : null}
          {globalError ? <p className={styles.error} role="alert">{globalError}</p> : null}

          <div className={styles.actions}>
            {!canGenerate ? (
              <a className={styles.primary} href={appUrl('/sign-in')}>Sign in to compare ↗</a>
            ) : (
              <button type="submit" className={styles.primary} disabled={!canStart}>
                {busy ? 'Comparing…' : `Compare ${selectedModels.length} models`}
              </button>
            )}
            {busy ? (
              <button type="button" className={styles.secondary} onClick={stopComparison}>Stop remaining</button>
            ) : null}
            <a className={styles.secondary} href={appPath('/')}>Back to sandbox</a>
          </div>
        </form>
      ) : null}

      {slots.length > 0 ? (
        <div className={styles.grid} aria-live="polite">
          {slots.map(slot => {
            const artifact = slot.run?.status === 'succeeded' ? slot.run.artifacts[0] : null;
            return (
              <article key={slot.model.model_id} className={styles.card}>
                <div className={styles.cardHead}>
                  <h2>{slot.model.name}</h2>
                  <span className={styles.year}>{slot.model.project_year}</span>
                </div>
                <div className={styles.frame}>
                  {artifact ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={appUrl(artifact.download_url)}
                      alt={`${slot.model.name} output for: ${prompt}`}
                      width={artifact.width}
                      height={artifact.height}
                    />
                  ) : (
                    <p className={styles.status}>
                      {slot.phase === 'waiting' && 'Waiting in comparison sequence…'}
                      {slot.phase === 'submitting' && 'Submitting run…'}
                      {slot.phase === 'running' && (slot.run?.status === 'queued' ? 'Queued…' : 'Generating…')}
                      {slot.phase === 'cancelled' && 'Cancelled.'}
                      {slot.phase === 'error' && (slot.error ?? 'Generation did not finish.')}
                    </p>
                  )}
                </div>
                {artifact ? (
                  <>
                    <p className={styles.cardMeta}>
                      {artifact.width} × {artifact.height} · seed {slot.run?.recipe?.seeds[0] ?? seedText}
                    </p>
                    <div className={styles.cardLinks}>
                      <a href={appUrl(artifact.download_url)} download>Download PNG</a>
                      {slot.run?.recipe ? (
                        <a
                          href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(slot.run.recipe, null, 2))}`}
                          download={`oldmodels-${slot.model.model_id}-${slot.run.run_id}-recipe.json`}
                        >
                          Recipe JSON
                        </a>
                      ) : null}
                    </div>
                  </>
                ) : null}
              </article>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
