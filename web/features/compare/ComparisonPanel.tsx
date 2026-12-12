/// <reference types="next" />
'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  ApiError,
  type Comparison,
  type Run,
  type SandboxClient,
} from '@/web/lib/client';
import { RunPanel } from '@/web/features/runs/RunPanel';
import styles from './ComparisonPanel.module.css';

export type ComparisonPanelProps = {
  comparison: Comparison;
  client: Pick<SandboxClient, 'retryComparisonChild' | 'cancelRun' | 'deleteRun'>;
  onRetryResult: (result: Comparison, retriedRunId: string) => void;
  onRunUpdated: (run: Run) => void;
  onRunDeleted: (runId: string) => void;
};

function canRetryChild(run: Run): boolean {
  return run.status === 'failed' && run.error?.retryable === true;
}

function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `retry-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function ComparisonPanel(props: ComparisonPanelProps) {
  return <ComparisonPanelInstance key={props.comparison.comparison_id} {...props} />;
}

function ComparisonPanelInstance({
  comparison,
  client,
  onRetryResult,
  onRunUpdated,
  onRunDeleted,
}: ComparisonPanelProps) {
  const instanceId = useId();
  const mountedRef = useRef(false);
  const comparisonIdRef = useRef(comparison.comparison_id);
  const slotRunIdsRef = useRef<string[]>(comparison.runs.map((run) => run.run_id));
  const idempotencyKeysRef = useRef<Record<string, string>>({});
  const retryTokenRef = useRef<Record<string, number>>({});
  const pendingRef = useRef<Record<string, boolean>>({});

  const [acknowledgedByRunId, setAcknowledgedByRunId] = useState<Record<string, boolean>>({});
  const acknowledgedRef = useRef<Record<string, boolean>>({});

  const [pendingByRunId, setPendingByRunId] = useState<Record<string, boolean>>({});
  const [retryErrorByRunId, setRetryErrorByRunId] = useState<Record<string, string | null>>({});

  useLayoutEffect(() => {
    comparisonIdRef.current = comparison.comparison_id;
  }, [comparison.comparison_id]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Replace idempotency / pending / error state when a slot gets a new child identity.
  useLayoutEffect(() => {
    const previous = slotRunIdsRef.current;
    const next = comparison.runs.map((run) => run.run_id);
    const cleared: string[] = [];
    for (const prevId of previous) {
      if (!next.includes(prevId)) {
        cleared.push(prevId);
        delete idempotencyKeysRef.current[prevId];
        delete pendingRef.current[prevId];
        delete acknowledgedRef.current[prevId];
        retryTokenRef.current[prevId] = (retryTokenRef.current[prevId] ?? 0) + 1;
      }
    }
    slotRunIdsRef.current = next;
    if (cleared.length === 0) return;
    setAcknowledgedByRunId(current => Object.fromEntries(Object.entries(current).filter(([id]) => !cleared.includes(id))));
    setPendingByRunId((current) => {
      const updated = { ...current };
      for (const runId of cleared) delete updated[runId];
      return updated;
    });
    setRetryErrorByRunId((current) => {
      const updated = { ...current };
      for (const runId of cleared) delete updated[runId];
      return updated;
    });
  }, [comparison.runs]);

  function idempotencyKeyFor(runId: string): string {
    const existing = idempotencyKeysRef.current[runId];
    if (existing) return existing;
    const created = newIdempotencyKey();
    idempotencyKeysRef.current[runId] = created;
    return created;
  }

  async function handleRetry(failedRunId: string) {
    const child = comparison.runs.find((run) => run.run_id === failedRunId);
    if (!child || !canRetryChild(child)) return;
    if (pendingRef.current[failedRunId] || acknowledgedRef.current[failedRunId]) return;

    const comparisonId = comparison.comparison_id;
    const token = (retryTokenRef.current[failedRunId] ?? 0) + 1;
    retryTokenRef.current[failedRunId] = token;
    const idempotencyKey = idempotencyKeyFor(failedRunId);

    pendingRef.current[failedRunId] = true;
    setPendingByRunId((current) => ({ ...current, [failedRunId]: true }));
    setRetryErrorByRunId((current) => ({ ...current, [failedRunId]: null }));

    try {
      const result = await client.retryComparisonChild(
        comparisonId,
        failedRunId,
        idempotencyKey,
      );
      if (
        !mountedRef.current ||
        comparisonIdRef.current !== comparisonId ||
        retryTokenRef.current[failedRunId] !== token
      ) {
        return;
      }
      if (result.comparison_id !== comparisonId) throw new Error('The service returned a different comparison.');
      // Keep the old failed child locked until the parent applies its successor.
      acknowledgedRef.current[failedRunId] = true;
      setAcknowledgedByRunId(current => ({ ...current, [failedRunId]: true }));
      // Acknowledged success: drop key so a later identity/retry gets a fresh one.
      delete idempotencyKeysRef.current[failedRunId];
      onRetryResult(result, failedRunId);
    } catch (error) {
      if (
        !mountedRef.current ||
        comparisonIdRef.current !== comparisonId ||
        retryTokenRef.current[failedRunId] !== token
      ) {
        return;
      }
      // Keep the same idempotency key for unchanged transport retries of this child.
      let message = 'The service could not retry this comparison child.';
      if (error instanceof ApiError) {
        message = error.detail.message;
      } else if (error instanceof Error) {
        message = error.message;
      }
      setRetryErrorByRunId((current) => ({ ...current, [failedRunId]: message }));
    } finally {
      if (
        mountedRef.current &&
        comparisonIdRef.current === comparisonId &&
        retryTokenRef.current[failedRunId] === token
      ) {
        pendingRef.current[failedRunId] = false;
        setPendingByRunId((current) => ({ ...current, [failedRunId]: false }));
      }
    }
  }

  const runClient = {
    cancelRun: client.cancelRun,
    deleteRun: client.deleteRun,
  };

  return (
    <section
      className={styles.root}
      aria-labelledby={`${instanceId}-title`}
      data-comparison-id={comparison.comparison_id}
      data-status={comparison.status}
    >
      <header className={styles.header}>
        <h2 id={`${instanceId}-title`} className={styles.title}>
          Comparison {comparison.comparison_id}
        </h2>
        <p className={styles.meta}>
          Status: <span className={styles.status}>{comparison.status}</span>
        </p>
        <p className={styles.meta}>Created: {comparison.created_at}</p>
        <p className={styles.meta}>
          Children: {comparison.runs.length} (shown independently; native dimensions retained)
        </p>
      </header>

      <ol className={styles.childList}>
        {comparison.runs.map((child, index) => {
          const retryPending = pendingByRunId[child.run_id] === true;
          const retryAcknowledged = acknowledgedByRunId[child.run_id] === true;
          const retryError = retryErrorByRunId[child.run_id] ?? null;
          const showRetry = canRetryChild(child);
          const childTitleId = `${instanceId}-child-${index}-label`;
          return (
            <li
              key={child.run_id}
              className={styles.childItem}
              data-run-id={child.run_id}
              data-model-id={child.model_id}
            >
              <div className={styles.childHeader}>
                <p id={childTitleId} className={styles.childTitle}>
                  Model {child.model_id}
                  <span className={styles.childRunId}> · run {child.run_id}</span>
                </p>
                <p className={styles.meta}>
                  Child status: <span className={styles.status}>{child.status}</span>
                </p>
              </div>

              <div className={styles.childPanel} aria-labelledby={childTitleId}>
                <RunPanel
                  run={child}
                  headingLevel={3}
                  client={runClient}
                  onUpdated={onRunUpdated}
                  onDeleted={onRunDeleted}
                />
              </div>

              {showRetry ? (
                <div className={styles.childActions}>
                  <button
                    type="button"
                    className={styles.secondary}
                    disabled={retryPending || retryAcknowledged}
                    aria-describedby={
                      retryError ? `${instanceId}-retry-error-${child.run_id}` : undefined
                    }
                    onClick={() => {
                      void handleRetry(child.run_id);
                    }}
                  >
                    {retryPending ? 'Retrying…' : retryAcknowledged ? 'Retry accepted' : 'Retry failed child'}
                  </button>
                </div>
              ) : null}

              {retryError ? (
                <p
                  id={`${instanceId}-retry-error-${child.run_id}`}
                  className={styles.error}
                  role="alert"
                >
                  {retryError}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export default ComparisonPanel;
