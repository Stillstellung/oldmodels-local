'use client';

import { useEffect, useState } from 'react';
import styles from './timeline.module.css';

/** Prepare bytes before the tap: awaiting a fetch can expire Safari's user activation. */
export function SaveImage({ url }: { url: string }) {
  const [prepared, setPrepared] = useState<{ url: string; file: File } | null>(null);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    setPrepared(null);
    setNotice('');
    if (!window.matchMedia('(any-pointer: coarse)').matches || !navigator.canShare || !navigator.share) return;
    const controller = new AbortController();
    async function prepare() {
      try {
        const source = new URL(url, window.location.href);
        if (source.origin !== window.location.origin) throw new Error('Invalid image origin');
        const response = await fetch(source, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('Image unavailable');
        const blob = await response.blob();
        if (blob.type !== 'image/png') throw new Error('Image unavailable');
        const file = new File([blob], 'oldmodels-generation.png', { type: 'image/png' });
        if (!controller.signal.aborted && navigator.canShare({ files: [file] })) setPrepared({ url, file });
      } catch {
        // The original image link remains available when sharing is unsupported or expired.
      }
    }
    void prepare();
    return () => controller.abort();
  }, [url]);

  function share() {
    if (!prepared || prepared.url !== url) return;
    setNotice('Choose Save Image in the share sheet to add it to Photos.');
    try {
      // Call synchronously in the click handler, and share the PNG only (no private URL).
      void navigator.share({ files: [prepared.file] }).catch(error => {
        if (error?.name === 'AbortError') setNotice('');
        else setNotice('Use Open image, then touch and hold the image to save it to Photos.');
      });
    } catch {
      setNotice('Use Open image, then touch and hold the image to save it to Photos.');
    }
  }

  return <div className={styles.mobileSave}>
    <div className={styles.runActions}>
      {prepared?.url === url ? <button type="button" onClick={share}>Save to Photos</button> : null}
      <a href={url} target="_blank" rel="noopener noreferrer">Open image</a>
    </div>
    <p role="status">{notice || 'On iPhone or iPad, open the image and touch and hold it to save to Photos.'}</p>
  </div>;
}
