import { APP_BASE_PATH, appPath } from './app-path.ts';

/** The public foundation serves the guide at /local. Keep testing links on their own preview. */
export function localGuide(section?: 'image' | 'audio' | 'video') {
  const path = APP_BASE_PATH === '/testing' ? appPath('/local') : '/local';
  return section ? `${path}#${section}` : path;
}
