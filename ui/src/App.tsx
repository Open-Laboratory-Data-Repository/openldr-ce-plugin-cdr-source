import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { getOpenldr } from './sdk';
import { t } from './i18n';
import { CopyPanel } from './CopyPanel';
import { CheckPanel } from './CheckPanel';
import { HeldPanel } from './HeldPanel';

const TABS = ['copy', 'check', 'held'] as const;
type Tab = typeof TABS[number];
const TAB_NAMES: Record<Tab, string> = { copy: 'tab.copy', check: 'tab.check', held: 'tab.held' };

/** The plugin page: its title and three tabs, Copy, Check and Held back, drawn as the v1 plugin's
 *  page draws its tabs. `pollMs` is how often a running copy or check is re-read. A tab's panel is
 *  added the first time it is opened and then stays, so switching keeps each one's place.
 *  Nothing is drawn until the host has sent the page language, so no string is read too early. */
export function App({ pollMs = 2000 }: { pollMs?: number }) {
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<Tab>('copy');
  const [opened, setOpened] = useState<Record<Tab, boolean>>({ copy: true, check: false, held: false });

  useEffect(() => {
    let cancelled = false;
    const go = () => { if (!cancelled) setReady(true); };
    // If the host never injected the SDK, draw anyway: the panel then shows the load error.
    try { getOpenldr().ready.then(go, go); } catch { go(); }
    return () => { cancelled = true; };
  }, []);

  if (!ready) return null;

  function open(next: Tab) {
    setTab(next);
    setOpened((o) => (o[next] ? o : { ...o, [next]: true }));
  }

  const pane = (name: Tab, body: ComponentChildren) => (opened[name] ? (
    <div class="cs-pane" role="tabpanel" id={`panel-${name}`} aria-labelledby={`tab-${name}`} hidden={tab !== name}>
      <div class="cs-body">{body}</div>
    </div>
  ) : null);

  return (
    <div class="cs-shell">
      <div class="cs-head">
        <h1 class="cs-title">{t('title')}</h1>
      </div>
      <div class="cs-tabs" role="tablist" aria-label={t('tabs.label')}>
        {TABS.map((name, i) => (
          <button
            key={name}
            type="button"
            role="tab"
            id={`tab-${name}`}
            // A panel is not in the page until its tab is first opened.
            aria-controls={opened[name] ? `panel-${name}` : undefined}
            aria-selected={tab === name}
            tabIndex={tab === name ? 0 : -1}
            class={`cs-tab${tab === name ? ' cs-tab-on' : ''}`}
            data-testid={`tab-${name}`}
            onClick={() => open(name)}
            onKeyDown={(e) => {
              const at = e.key === 'ArrowRight' ? (i + 1) % TABS.length
                : e.key === 'ArrowLeft' ? (i + TABS.length - 1) % TABS.length
                  : e.key === 'Home' ? 0
                    : e.key === 'End' ? TABS.length - 1 : null;
              if (at === null) return;
              e.preventDefault();
              const next = TABS[at]!;
              open(next);
              document.getElementById(`tab-${next}`)?.focus();
            }}
          >
            {t(TAB_NAMES[name])}
          </button>
        ))}
      </div>
      {pane('copy', <CopyPanel pollMs={pollMs} shown={tab === 'copy'} />)}
      {pane('check', <CheckPanel pollMs={pollMs} shown={tab === 'check'} />)}
      {pane('held', <HeldPanel pollMs={pollMs} shown={tab === 'held'} />)}
    </div>
  );
}
