const STEADY_STATES = new Set(['idle', 'running']);

function tickStates(result) {
  if (!result) return [];
  const items = Array.isArray(result) ? result : [result];
  return items.map(item => item?.state).filter(Boolean);
}

/** Maintenance is independent of admission; a failed step cannot skip later purges. */
export async function maintain(service, { scheduled = false, reconcile = true, autoSave = true } = {}) {
  const failures = [];
  let tickResult = null;
  const shouldReconcile = scheduled || reconcile;
  for (const [name, step] of [
    ['accounts', () => scheduled ? service.accountMaintenance?.() : null],
    ['account_retention', () => scheduled ? service.accountRetention?.() : null],
    ['dispatcher', async () => { tickResult = await service.dispatcher?.tick(); }],
    ['reconcile', () => shouldReconcile ? service.store.reconcile() : null],
    ['account_autosave', () => {
      if (scheduled || autoSave === true) return service.autoSave?.();
      if (autoSave === 'on_complete' && tickStates(tickResult).includes('completed')) return service.autoSave?.();
      return null;
    }],
    // Reads already enforce expiry. Global purges run on the durable scheduler,
    // rather than making each owner's status poll wait for unrelated cleanup.
    ['outputs', () => scheduled ? service.outputs.purge() : null],
    ['uploads', () => scheduled ? service.uploads.purge() : null],
    ['throttles', () => scheduled ? service.db.query('DELETE FROM request_buckets WHERE expires_at < now()') : null],
  ]) {
    try { await step(); }
    catch { failures.push(name); }
  }
  if (failures.length) {
    console.error(JSON.stringify({ event: 'maintenance_failed', steps: failures }));
    throw new Error('Maintenance incomplete');
  }
  if (scheduled) await service.db.query(`INSERT INTO operational_heartbeats(name,last_success_at)
    VALUES ('maintenance',now()) ON CONFLICT(name) DO UPDATE SET last_success_at=excluded.last_success_at`);
  const states = tickStates(tickResult);
  const changed = shouldReconcile || states.some(state => !STEADY_STATES.has(state));
  return { tickResult, changed };
}
