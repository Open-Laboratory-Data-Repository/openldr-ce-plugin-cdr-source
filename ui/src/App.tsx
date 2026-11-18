import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Toaster } from '@/components/ui/sonner';
import { cn } from '@/lib/cn';
import { getOpenldr } from './sdk';
import { checkApi } from './api';
import { t } from './i18n';
import { CopyPanel } from './CopyPanel';
import { CheckPanel } from './CheckPanel';
import { HeldPanel } from './HeldPanel';
import { GuidePanel } from './GuidePanel';
import { DotsMenu, MenuItem } from './parts';
import { PageMenuContext, type PageAction, type PageMenu, type TabName } from './menu';

const TABS = ['copy', 'check', 'held', 'guide'] as const;
type Tab = TabName;
const TAB_NAMES: Record<Tab, string> = { copy: 'tab.copy', check: 'tab.check', held: 'tab.held', guide: 'tab.guide' };
const isTab = (v: string): v is Tab => (TABS as readonly string[]).includes(v);

type Shown = Array<Pick<PageAction, 'id' | 'label' | 'separatorBefore'>>;
const signature = (list: Shown) => list.map((a) => `${a.id}|${a.label}|${a.separatorBefore ? 1 : 0}`).join('\n');

/** The plugin page: four tabs, Copy, Check, Held back and Guide, and one dots menu at the right end
 *  of the tab bar whose items follow the tab in front. The Guide tab has no items, so the menu is
 *  not drawn there; a box of the same size keeps the tabs where they were. The studio's shell already shows the plugin's
 *  name, so the page has no heading of its own. `pollMs` is how often a running copy or check is
 *  re-read. A tab's panel is added the first time it is opened and then stays, so switching
 *  keeps each one's place. Nothing is drawn until the host has sent the page language. */
export function App({ pollMs = 2000 }: { pollMs?: number }) {
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<Tab>('copy');
  const [opened, setOpened] = useState<Record<Tab, boolean>>({ copy: true, check: false, held: false, guide: false });
  const [menuOpen, setMenuOpen] = useState(false);
  const [shown, setShown] = useState<Record<Tab, Shown>>({ copy: [], check: [], held: [], guide: [] });
  const handlers = useRef<Record<Tab, { actions: PageAction[]; fallback: () => HTMLElement | null }>>({
    copy: { actions: [], fallback: () => null }, check: { actions: [], fallback: () => null }, held: { actions: [], fallback: () => null },
    guide: { actions: [], fallback: () => null },
  });
  const button = useRef<HTMLButtonElement>(null);
  /** The tabs this person may use. A person who may only correct held requests sees Feedback and
   *  Guide (CE design 2026-11-18-held-corrections). */
  const [allowed, setAllowed] = useState<readonly Tab[]>(TABS);

  const publish = useCallback((name: Tab, actions: PageAction[], fallback: () => HTMLElement | null) => {
    handlers.current[name] = { actions, fallback };
    const next: Shown = actions.map(({ id, label, separatorBefore }) => ({ id, label, separatorBefore }));
    setShown((was) => (signature(was[name]) === signature(next) ? was : { ...was, [name]: next }));
  }, []);
  const menu = useMemo<PageMenu>(() => ({ publish, button }), [publish]);

  useEffect(() => {
    let cancelled = false;
    const go = () => {
      if (cancelled) return;
      void checkApi.access().then((a) => {
        if (cancelled) return;
        if (!a.full) {
          setAllowed(['held', 'guide']);
          setTab('held');
          setOpened((o) => ({ ...o, held: true }));
        }
        setReady(true);
      });
    };
    // If the host never injected the SDK, draw anyway: the panel then shows the load error.
    try { getOpenldr().ready.then(go, go); } catch { go(); }
    return () => { cancelled = true; };
  }, []);

  const items = shown[tab];
  const fallback = () => handlers.current[tab].fallback();
  // No menu stays open with nothing in it. Focus that was in it goes to the tab's status line.
  useEffect(() => {
    if (!menuOpen || items.length > 0) return;
    const hadFocus = document.activeElement?.closest('[role="menu"]') != null;
    setMenuOpen(false);
    if (hadFocus) fallback()?.focus();
  }, [menuOpen, items.length]);
  // The items belong to one tab; switching tab closes the menu.
  useEffect(() => { setMenuOpen(false); }, [tab]);

  if (!ready) return null;

  function open(next: string) {
    if (!isTab(next)) return;
    setTab(next);
    setOpened((o) => (o[next] ? o : { ...o, [next]: true }));
  }

  // A panel is not in the page until its tab is first opened. Once opened it stays mounted, and
  // the page marks it hidden while another tab is in front (Radix does not, for a forced mount).
  // Each panel fills the frame's height. The Copy and Held back tables scroll their own rows, so
  // their pagination stays in view; Check results and the guide scroll as a whole.
  const pane = (name: Tab, body: ReactNode) => (opened[name] && allowed.includes(name) ? (
    <TabsContent value={name} forceMount hidden={tab !== name} id={`panel-${name}`} aria-labelledby={`tab-${name}`} className={cn('mt-0 flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden', name === 'guide' ? 'p-4' : name !== 'check' && 'px-4 pt-4', name === 'guide' ? 'overflow-y-auto' : 'overflow-hidden')}>
      {body}
    </TabsContent>
  ) : null);

  const choose = (id: string) => handlers.current[tab].actions.find((a) => a.id === id)?.onSelect();

  return (
    <PageMenuContext.Provider value={menu}>
      <div className="flex h-dvh flex-col bg-background text-foreground">
        <Tabs value={tab} onValueChange={open} className="flex min-h-0 flex-1 flex-col">
          {/* The tab bar: the tabs, and at its right end the page's one dots menu. Its rule runs edge to edge. */}
          <div className="flex items-center gap-2 border-b border-border pl-4 pr-2" data-testid="tab-bar">
            <TabsList aria-label={t('tabs.label')} className="h-auto min-w-0 flex-1 gap-0 overflow-x-auto border-b-0 sm:gap-1">
              {allowed.map((name) => (
                <TabsTrigger
                  key={name}
                  className="px-2 sm:px-3"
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
            {tab === 'guide' ? (
              // No items here, so no menu. The box is the button's size, so the tab bar does not move.
              <span aria-hidden="true" className="h-8 w-8 shrink-0" data-testid="page-actions-spacer" />
            ) : (
              <DotsMenu
                testId="page-actions"
                label={t('page.actions')}
                open={menuOpen}
                onOpenChange={setMenuOpen}
                disabled={items.length === 0}
                triggerRef={button}
                fallback={fallback}
              >
                {items.map((a) => (
                  <Fragment key={a.id}>
                    {a.separatorBefore ? <DropdownMenuSeparator /> : null}
                    <MenuItem data-testid={a.id} onSelect={() => choose(a.id)}>{a.label}</MenuItem>
                  </Fragment>
                ))}
              </DotsMenu>
            )}
          </div>
          {pane('copy', <CopyPanel pollMs={pollMs} shown={tab === 'copy'} />)}
          {pane('check', <CheckPanel pollMs={pollMs} shown={tab === 'check'} />)}
          {pane('held', <HeldPanel pollMs={pollMs} shown={tab === 'held'} />)}
          {pane('guide', <GuidePanel />)}
        </Tabs>
      </div>
      <Toaster />
    </PageMenuContext.Provider>
  );
}
