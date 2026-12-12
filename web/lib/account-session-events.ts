export const ACCOUNT_SESSION_CHANGED = 'oldmodels:account-session-changed';

export type AccountSessionChangedDetail = {
  identityChanged: boolean;
};

const STORAGE_KEY = 'oldmodels-account-session-change';

export function dispatchAccountSessionChanged(detail: AccountSessionChangedDetail): void {
  window.dispatchEvent(new CustomEvent<AccountSessionChangedDetail>(ACCOUNT_SESSION_CHANGED, { detail }));
  let nonce: string;
  try { nonce = crypto.randomUUID(); } catch { nonce = `${Date.now()}-${Math.random()}`; }
  const message = { ...detail, nonce };
  let channel: BroadcastChannel | null = null;
  try {
    if ('BroadcastChannel' in window) {
      channel = new BroadcastChannel(ACCOUNT_SESSION_CHANGED);
      channel.postMessage(message);
      return;
    }
  } catch { /* fall through to storage when BroadcastChannel is blocked */ }
  finally { try { channel?.close(); } catch { /* best-effort cleanup */ } }
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(message)); }
  catch { /* notification transport is advisory; the local event already fired */ }
}

export function subscribeAccountSessionChanged(listener: (detail: AccountSessionChangedDetail) => void): () => void {
  const onEvent = (event: Event) => {
    const detail = (event as CustomEvent<AccountSessionChangedDetail>).detail;
    if (detail && typeof detail.identityChanged === 'boolean') listener({ identityChanged: detail.identityChanged });
  };
  window.addEventListener(ACCOUNT_SESSION_CHANGED, onEvent);
  let channel: BroadcastChannel | null = null;
  try { if ('BroadcastChannel' in window) channel = new BroadcastChannel(ACCOUNT_SESSION_CHANGED); } catch { /* use storage fallback */ }
  if (channel) channel.onmessage = event => onEvent(new CustomEvent(ACCOUNT_SESSION_CHANGED, { detail: event.data }));
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return;
    try { onEvent(new CustomEvent(ACCOUNT_SESSION_CHANGED, { detail: JSON.parse(event.newValue) })); } catch { /* ignore malformed notifications */ }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(ACCOUNT_SESSION_CHANGED, onEvent);
    window.removeEventListener('storage', onStorage);
    channel?.close();
  };
}
