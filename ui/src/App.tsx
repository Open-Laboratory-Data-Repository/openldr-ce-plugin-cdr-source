import { useEffect, useState, type ReactNode } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { getOpenldr } from './sdk';
import { t } from './i18n';
import { CopyPanel } from './CopyPanel';
import { CheckPanel } from './CheckPanel';
import { HeldPanel } from './HeldPanel';

const TABS = ['copy', 'check', 'held'] as const;
type Tab = typeof TABS[number];
const TAB_NAMES: Record<Tab, string> = { copy: 'tab.copy', check: 'tab.check', held: 'tab.held' };
const isTab = (v: string): v is Tab => (TABS as readonly string[]).includes(v);

/** The plugin page: its title and three tabs, Copy, Check and Held back, drawn as a studio page
 *  draws its tabs. `pollMs` is how often a running copy or check is re-read. A tab's panel is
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

  function open(next: string) {
    if (!isTab(next)) return;
    setTab(next);
    setOpened((o) => (o[next] ? o : { ...o, [next]: true }));
  }

  // A panel is not in the page until its tab is first opened. Once opened it stays mounted, and
  // the page marks it hidden while another tab is in front (Radix does not, for a forced mount).
  const pane = (name: Tab, body: ReactNode) => (opened[name] ? (
    <TabsContent value={name} forceMount hidden={tab !== name} id={`panel-${name}`} aria-labelledby={`tab-${name}`} className="mt-0 flex min-h-0 flex-col overflow-y-auto p-4">
      {body}
    </TabsContent>
  ) : null);

  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      <div className="border-b border-border px-4 py-3">
        <h1 className="m-0 text-lg font-semibold">{t('title')}</h1>
      </div>
      <Tabs value={tab} onValueChange={open} className="flex min-h-0 flex-1 flex-col">
        <TabsList aria-label={t('tabs.label')} className="h-auto w-full overflow-x-auto px-4">
          {TABS.map((name) => (
            <TabsTrigger
              key={name}
              value={name}
              id={`tab-${name}`}
              aria-controls={opened[name] ? `panel-${name}` : undefined}
              data-testid={`tab-${name}`}
              // Radix selects on mousedown and on focus. A click with no mousedown (a script, an
              // assistive tool) selects too.
              onClick={() => open(name)}
            >
              {t(TAB_NAMES[name])}
            </TabsTrigger>
          ))}
        </TabsList>
        {pane('copy', <CopyPanel pollMs={pollMs} shown={tab === 'copy'} />)}
        {pane('check', <CheckPanel pollMs={pollMs} shown={tab === 'check'} />)}
        {pane('held', <HeldPanel pollMs={pollMs} shown={tab === 'held'} />)}
      </Tabs>
    </div>
  );
}
