import { createContext, useContext, useEffect, useRef, type RefObject } from 'react';

// The page has one dots menu, at the right end of the tab bar. Each tab says which items it
// offers now; the menu shows the items of the tab in front. An item the server would refuse is
// not offered at all.

export type TabName = 'copy' | 'check' | 'held' | 'guide';

export interface PageAction {
  /** The item's data-testid. */
  id: string;
  label: string;
  onSelect: () => void;
  /** Draw a separator above this item. */
  separatorBefore?: boolean;
}

export interface PageMenu {
  publish: (tab: TabName, actions: PageAction[], fallback: () => HTMLElement | null) => void;
  /** The menu's button, so a tab can give focus back to it after a press. */
  button: RefObject<HTMLButtonElement>;
}

export const PageMenuContext = createContext<PageMenu | null>(null);

/** Offers `actions` in the page menu while `tab` is in front. `fallback` takes focus when the
 *  menu closes and its button is off. Runs after every render, so the items follow the state. */
export function usePageActions(tab: TabName, actions: PageAction[], fallback: () => HTMLElement | null) {
  const menu = useContext(PageMenuContext);
  const latest = useRef({ actions, fallback });
  latest.current = { actions, fallback };
  useEffect(() => { menu?.publish(tab, latest.current.actions, latest.current.fallback); });
  return menu?.button ?? null;
}
