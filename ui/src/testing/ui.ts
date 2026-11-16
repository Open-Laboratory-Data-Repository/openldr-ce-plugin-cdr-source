import { act, fireEvent, screen } from '@testing-library/react';

// How the tests drive the Radix parts the way a person does. Radix opens a dots menu on
// pointerdown, not on click; a select opens and picks on click when the pointer is not a mouse,
// which is what a bare test event looks like. Menus, selects, sheets and dialogs draw into
// document.body through a portal, so their parts are found on `screen`, not inside a panel.

/** Presses a dots menu button: pointerdown, as a mouse does, then the click. */
export function pressMenu(trigger: HTMLElement) {
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
  fireEvent.click(trigger);
}

/** A pointerdown outside an open menu, which closes it. Radix starts listening a tick after the
 *  menu opens, so the caller waits for that first. */
export function pressOutside(el: HTMLElement) {
  fireEvent.pointerDown(el, { button: 0, ctrlKey: false, pointerType: 'mouse' });
  fireEvent.click(el);
}

const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];

/** Opens a select, reads its options as [value, text] pairs, and closes it again. */
export function readOptions(trigger: HTMLElement): Array<[string, string]> {
  fireEvent.click(trigger);
  const out = options().map((o): [string, string] => [o.getAttribute('data-value') ?? '', o.textContent ?? '']);
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  return out;
}

/** Opens a select and picks the option whose value is `value`. */
export function chooseOption(trigger: HTMLElement, value: string) {
  fireEvent.click(trigger);
  const option = options().find((o) => o.getAttribute('data-value') === value);
  if (!option) throw new Error(`no option ${value}`);
  fireEvent.click(option);
}

/** The value a select shows. Each trigger on the page carries it as data-value. */
export const valueOf = (trigger: HTMLElement) => trigger.getAttribute('data-value');

/** Moves focus, inside act, so the menus see it at once. */
export function focusOn(el: HTMLElement) {
  act(() => el.focus());
}

/** Leaves focus on the page body by blurring what has it. */
export function blurToBody() {
  act(() => (document.activeElement as HTMLElement | null)?.blur());
}

export { screen };
