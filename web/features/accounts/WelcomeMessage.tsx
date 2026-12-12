'use client';

import { useEffect, useState } from 'react';
import { appPath } from '../../lib/app-path';

export function WelcomeMessage({ requested }: { requested: boolean }) {
  const [admitted, setAdmitted] = useState(false);
  useEffect(() => {
    if (!requested) return;
    let active = true;
    void fetch(appPath('/api/account/session'), { method: 'POST', credentials: 'same-origin', cache: 'no-store' })
      .then(response => { if (active && response.ok) { setAdmitted(true); window.history.replaceState({}, '', appPath('/')); } })
      .catch(() => {});
    return () => { active = false; };
  }, [requested]);
  return admitted ? <p className="accountWelcome" role="status">Welcome to Old Models. Your account is ready.</p> : null;
}
