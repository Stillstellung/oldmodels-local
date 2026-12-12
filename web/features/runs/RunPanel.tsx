/// <reference types="next" />
'use client';

import { appUrl } from '../../lib/app-path';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  ApiError,
  type Run,
  type SandboxClient,
} from '@/web/lib/client';
import styles from './RunPanel.module.css';

export type RunPanelProps = {
  run: Run;
  headingLevel?: 2 | 3;
  client: Pick<SandboxClient, 'cancelRun' | 'deleteRun'>;
  onUpdated: (run: Run) => void;
  onDeleted: (runId: string) => void;
};

const NONTERMINAL = new Set<Run['status']>([
  'validating',
  'queued',
  'starting',
  'running',
  'reviewing',
]);

const FIDELITY_LABEL: Record<NonNullable<Run['recipe']>['fidelity'], string> = {
  'reference-implementation': 'Reference implementation',
  'verified-port': 'Verified port',
  reconstruction: 'Reconstruction',
};

function seedForArtifact(
  recipe: Run['recipe'],
  artifactId: string,
): number | null {
  if (!recipe) return null;
  const matched = recipe.outputs.find((output) => output.artifact_id === artifactId);
  if (matched) return matched.seed;
  return null;
}

function formatErrorDetail(error: NonNullable<Run['error']>): string {
  const parts = [error.message, `code ${error.code}`];
  if (error.retryable) {
    if (error.retry_after_seconds !== null) {
      parts.push(`retryable after ${error.retry_after_seconds}s`);
    } else {
      parts.push('retryable');
    }
  }
  if (error.field) parts.push(`field ${error.field}`);
  return parts.join(' · ');
}

export function RunPanel(props: RunPanelProps) {
  return <RunPanelInstance key={props.run.run_id} {...props} />;
}

function RunPanelInstance({ run, client, onUpdated, onDeleted, headingLevel = 2 }: RunPanelProps) {
  const Heading = headingLevel === 3 ? 'h3' : 'h2';
  const SectionHeading = headingLevel === 3 ? 'h4' : 'h3';
  const instanceId = useId();
  const mountedRef = useRef(false);
  const latestRunRef = useRef(run);
  useLayoutEffect(() => { latestRunRef.current = run; }, [run]);
  const runIdRef = useRef(run.run_id);
  const cancelTokenRef = useRef(0);
  const deleteTokenRef = useRef(0);
  const cancelPendingRef = useRef(false);
  const deletePendingRef = useRef(false);

  const [cancelPending, setCancelPending] = useState(false);
  const [deletePending, setDeletePending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [recipeLink, setRecipeLink] = useState<{ recipe: Run['recipe']; url: string } | null>(null);
  const now = useExpiryClock(run);
  const runExpired = run.status === 'expired' || (now !== null && Date.parse(run.expires_at) <= now);
  const recipeObjectUrl = recipeLink?.recipe === run.recipe ? recipeLink?.url : null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const canCancel = NONTERMINAL.has(run.status) && !runExpired;

  useEffect(() => {
    let objectUrl: string | null = null;
    if (run.status === 'succeeded' && run.recipe && !runExpired) {
      const blob = new Blob([JSON.stringify(run.recipe, null, 2)], {
        type: 'application/json',
      });
      objectUrl = URL.createObjectURL(blob);
      setRecipeLink({ recipe: run.recipe, url: objectUrl });
    } else {
      setRecipeLink(null);
    }
    return () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [run.run_id, run.status, run.recipe, runExpired]);

  async function handleCancel() {
    if (!canCancel || cancelPendingRef.current || deletePendingRef.current) return;
    const runId = run.run_id;
    const token = ++cancelTokenRef.current;
    cancelPendingRef.current = true;
    setCancelPending(true);
    setActionError(null);
    try {
      const updated = await client.cancelRun(runId);
      if (!mountedRef.current || runIdRef.current !== runId || cancelTokenRef.current !== token) {
        return;
      }
      const latest = latestRunRef.current;
      // A terminal poll wins over an in-flight cancellation response. Timestamp
      // ordering also protects a newer nonterminal poll from an older response.
      if (updated.run_id !== runId || !NONTERMINAL.has(latest.status) ||
          Date.parse(updated.updated_at) < Date.parse(latest.updated_at)) return;
      onUpdated(updated);
    } catch (error) {
      if (!mountedRef.current || runIdRef.current !== runId || cancelTokenRef.current !== token) {
        return;
      }
      if (error instanceof ApiError) {
        setActionError(error.detail.message);
      } else if (error instanceof Error) {
        setActionError(error.message);
      } else {
        setActionError('The service could not cancel this run.');
      }
    } finally {
      if (mountedRef.current && runIdRef.current === runId && cancelTokenRef.current === token) {
        cancelPendingRef.current = false;
        setCancelPending(false);
      }
    }
  }

  async function handleDelete() {
    if (deletePendingRef.current || cancelPendingRef.current) return;
    const runId = run.run_id;
    const token = ++deleteTokenRef.current;
    deletePendingRef.current = true;
    setDeletePending(true);
    setActionError(null);
    try {
      await client.deleteRun(runId);
      if (!mountedRef.current || runIdRef.current !== runId || deleteTokenRef.current !== token) {
        return;
      }
      onDeleted(runId);
    } catch (error) {
      if (!mountedRef.current || runIdRef.current !== runId || deleteTokenRef.current !== token) {
        return;
      }
      if (error instanceof ApiError) {
        setActionError(error.detail.message);
      } else if (error instanceof Error) {
        setActionError(error.message);
      } else {
        setActionError('The service could not delete this run.');
      }
    } finally {
      if (mountedRef.current && runIdRef.current === runId && deleteTokenRef.current === token) {
        deletePendingRef.current = false;
        setDeletePending(false);
      }
    }
  }

  const showSucceededOutputs = run.status === 'succeeded' && !runExpired;
  const showPreview = !runExpired && ['running', 'reviewing', 'succeeded'].includes(run.status) && run.preview?.review_status === 'passed';
  const progressLabel =
    run.progress === null
      ? 'Progress unknown'
      : `${run.progress.completed} / ${run.progress.total} ${run.progress.unit}`;

  return (
    <section
      className={styles.root}
      aria-labelledby={`${instanceId}-title`}
      data-run-id={run.run_id}
      data-status={run.status}
    >
      <header className={styles.header}>
        <Heading id={`${instanceId}-title`} className={styles.title}>
          Run {run.run_id}
        </Heading>
        <p className={styles.meta}>Model: {run.model_id}</p>
        <p className={styles.meta}>
          Status: <span className={styles.status}>{run.status}</span>
        </p>
        {run.cancel_requested ? (
          <p className={styles.notice} role="status">
            Cancel was requested. This is not proof the worker has stopped.
          </p>
        ) : null}
        <p className={styles.meta}>{progressLabel}</p>
        {run.wait_estimate_seconds !== null ? (
          <p className={styles.meta}>Estimated wait: {run.wait_estimate_seconds}s</p>
        ) : null}
        <p className={styles.meta}>Created: {run.created_at}</p>
        <p className={styles.meta}>Updated: {run.updated_at}</p>
        <p className={styles.meta}>Expires: {run.expires_at}</p>
      </header>

      {runExpired ? (
        <p className={styles.notice} role="status">
          This run has expired. Results are no longer available for download.
        </p>
      ) : null}

      {run.error ? (
        <p className={styles.error} role="alert">
          {formatErrorDetail(run.error)}
        </p>
      ) : null}

      {showPreview && now !== null && Date.parse(run.preview!.url_expires_at) > now ? (
        <section className={styles.section} aria-labelledby={`${instanceId}-preview`}>
          <SectionHeading id={`${instanceId}-preview`} className={styles.sectionTitle}>
            Preview
          </SectionHeading>
          <figure className={styles.artifact}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              className={styles.image}
              src={appUrl(run.preview!.download_url)}
              alt={`Preview for run ${run.run_id}`}
              style={{ width: run.preview!.width }}
              width={run.preview!.width}
              height={run.preview!.height}
            />
            <figcaption className={styles.caption}>
              {run.preview!.width}×{run.preview!.height}
              {' · '}
              <a className={styles.link} href={appUrl(run.preview!.download_url)}>
                Download preview
              </a>
            </figcaption>
          </figure>
        </section>
      ) : null}

      {showPreview && now !== null && Date.parse(run.preview!.url_expires_at) <= now ?
        <p className={styles.notice}>Preview link expired. Waiting for a refreshed link.</p> : null}

      {showSucceededOutputs ? (
        <section className={styles.section} aria-labelledby={`${instanceId}-artifacts`}>
          <SectionHeading id={`${instanceId}-artifacts`} className={styles.sectionTitle}>
            Artifacts
          </SectionHeading>
          {run.artifacts.length === 0 ? (
            <p className={styles.meta}>No artifacts were returned for this succeeded run.</p>
          ) : (
            <ul className={styles.artifactList}>
              {run.artifacts.map((artifact, index) => {
                const seed = seedForArtifact(run.recipe, artifact.artifact_id);
                return (
                  <li key={artifact.artifact_id} className={styles.artifactItem}>
                    <figure className={styles.artifact}>
                      {now !== null && Date.parse(artifact.url_expires_at) > now && artifact.review_status === 'passed' ? <>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        className={styles.image}
                        src={appUrl(artifact.download_url)}
                        alt={`Output ${index + 1} for run ${run.run_id}`}
                        style={{ width: artifact.width }}
                        width={artifact.width}
                        height={artifact.height}
                      />
                      </> : <p className={styles.notice}>Download link unavailable or expired. Waiting for a refreshed link.</p>}
                      <figcaption className={styles.caption}>
                        <span>
                          {artifact.width}×{artifact.height}
                          {seed !== null ? ` · seed ${seed}` : ' · seed unknown'}
                        </span>
                        {now !== null && Date.parse(artifact.url_expires_at) > now && artifact.review_status === 'passed' ? <a className={styles.link} href={appUrl(artifact.download_url)}>
                          Download
                        </a> : null}
                      </figcaption>
                    </figure>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      {showSucceededOutputs && run.recipe ? (
        <section className={styles.section} aria-labelledby={`${instanceId}-recipe`}>
          <SectionHeading id={`${instanceId}-recipe`} className={styles.sectionTitle}>
            Recipe
          </SectionHeading>
          <p className={styles.meta}>
            Fidelity: {FIDELITY_LABEL[run.recipe.fidelity]} ({run.recipe.fidelity})
          </p>
          <dl className={styles.provenance}>
            <div>
              <dt>Accession</dt>
              <dd>{run.recipe.accession_id}</dd>
            </div>
            <div>
              <dt>Runtime</dt>
              <dd>{run.recipe.runtime_id}</dd>
            </div>
            <div>
              <dt>Preset</dt>
              <dd>{run.recipe.preset_id}</dd>
            </div>
            <div>
              <dt>Policy</dt>
              <dd>{run.recipe.policy_version}</dd>
            </div>
            <div>
              <dt>Input</dt>
              <dd>
                {run.recipe.input.kind === 'text'
                  ? `text: ${run.recipe.input.prompt}`
                  : run.recipe.input.kind === 'image' ? `image: ${run.recipe.input.source_image_id}` : 'latent: seeded random input'}
              </dd>
            </div>
            <div>
              <dt>Environment</dt>
              <dd>
                {run.recipe.environment.gpu_type}; precision {run.recipe.environment.precision};
                container {run.recipe.environment.container_digest}
                {Object.keys(run.recipe.environment.framework_versions).length > 0
                  ? `; frameworks ${Object.entries(run.recipe.environment.framework_versions)
                      .map(([name, version]) => `${name}@${version}`)
                      .join(', ')}`
                  : ''}
              </dd>
            </div>
            <div>
              <dt>Components</dt>
              <dd>
                <ul className={styles.componentList}>
                  {run.recipe.components.map((component) => (
                    <li key={`${component.component_id}-${component.role}`}>
                      {component.component_id} ({component.role}) · {component.sha256}
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          </dl>
          {recipeObjectUrl ? (
            <p className={styles.meta}>
              <a
                className={styles.link}
                href={recipeObjectUrl}
                download={`run-${run.run_id}-recipe.json`}
              >
                Download recipe JSON
              </a>
            </p>
          ) : null}
        </section>
      ) : null}

      {actionError ? (
        <p className={styles.error} role="alert">
          {actionError}
        </p>
      ) : null}

      <div className={styles.actions}>
        {canCancel ? (
          <button
            type="button"
            className={styles.secondary}
            onClick={handleCancel}
            disabled={cancelPending || deletePending}
          >
            {cancelPending ? 'Cancelling…' : 'Cancel run'}
          </button>
        ) : null}
        <button
          type="button"
          className={styles.danger}
          onClick={handleDelete}
          disabled={deletePending || cancelPending}
        >
          {deletePending ? 'Deleting…' : 'Delete run'}
        </button>
      </div>
    </section>
  );
}

export default RunPanel;

/** Local expiry timer only; the parent owns server polling and URL refresh. */
function useExpiryClock(run: Run) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const deadlines = [run.expires_at, ...run.artifacts.map(a => a.url_expires_at), run.preview?.url_expires_at]
      .filter((value): value is string => Boolean(value)).map(Date.parse);
    function tick() {
      const current = Date.now();
      setNow(current);
      const next = Math.min(...deadlines.filter(time => time > current));
      if (Number.isFinite(next)) timer = setTimeout(tick, Math.min(next - current + 1, 2147483647));
    }
    tick();
    return () => clearTimeout(timer);
  }, [run.expires_at, run.artifacts, run.preview]);
  // Once mounted, evaluate newly supplied expiry dates against the current
  // clock during render, rather than the previous timer tick's timestamp.
  return now === null ? null : Math.max(now, Date.now());
}
