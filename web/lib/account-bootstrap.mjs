export const ACCOUNT_BOOTSTRAP_REFRESH_WINDOW_MS = 10 * 60 * 1000;

export function shouldRefreshAccountBridge(marker, userId, now = Date.now(), force = false) {
  if (force || marker?.userId !== userId) return true;
  const expiresAt = Date.parse(marker?.expiresAt ?? '');
  return !Number.isFinite(expiresAt) || expiresAt - now <= ACCOUNT_BOOTSTRAP_REFRESH_WINDOW_MS;
}
