/** Next inlines this public value at build time, matching next.config.basePath. */
export const APP_BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? '';
if (!['', '/testing', '/sandbox'].includes(APP_BASE_PATH)) throw new Error('Invalid application base path.');

/** Prefix local paths once. External URLs, protocol-relative URLs and anchors stay intact. */
export function appPath(path: string): string {
  if (!APP_BASE_PATH || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return path;
  const pathname = path.split(/[?#]/, 1)[0];
  if (pathname === APP_BASE_PATH || pathname.startsWith(`${APP_BASE_PATH}/`)) return path;
  return `${APP_BASE_PATH}${path}`;
}

/** Service contracts keep canonical URLs; only same-origin presentation paths move. */
export function appUrl(value: string, origin = typeof window === 'undefined' ? undefined : window.location.origin): string {
  if (value.startsWith('/') && !value.startsWith('//')) return appPath(value);
  if (!origin || !APP_BASE_PATH) return value;
  try {
    const url = new URL(value);
    if (url.origin !== origin || url.username || url.password) return value;
    return `${url.origin}${appPath(url.pathname + url.search + url.hash)}`;
  } catch { return value; }
}

/** Reject cross-origin or unexpected preview endpoints before prefixing. */
export function sourcePreviewPath(value: string, sourceId: string, origin: string): string {
  const url = new URL(value, origin);
  const endpoint = '/api/source-images';
  if (url.origin !== origin || url.username || url.password || url.hash ||
      ![endpoint, appPath(endpoint)].includes(url.pathname) ||
      url.searchParams.getAll('id').length !== 1 || url.searchParams.get('id') !== sourceId) throw new Error('The upload preview was invalid.');
  return appPath(url.pathname + url.search);
}
