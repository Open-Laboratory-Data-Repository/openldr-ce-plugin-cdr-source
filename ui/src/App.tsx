import { useEffect, useState } from 'preact/hooks';
import { getOpenldr } from './sdk';
import { t } from './i18n';
import { CopyPanel } from './CopyPanel';

/** The plugin page: its title and the copy controls. `pollMs` is how often a running copy is re-read.
 *  Nothing is drawn until the host has sent the page language, so no string is read too early. */
export function App({ pollMs = 2000 }: { pollMs?: number }) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const go = () => { if (!cancelled) setReady(true); };
    // If the host never injected the SDK, draw anyway: the panel then shows the load error.
    try { getOpenldr().ready.then(go, go); } catch { go(); }
    return () => { cancelled = true; };
  }, []);

  if (!ready) return null;

  return (
    <div class="cs-shell">
      <div class="cs-body">
        <h1 class="cs-title">{t('title')}</h1>
        <CopyPanel pollMs={pollMs} />
      </div>
    </div>
  );
}
