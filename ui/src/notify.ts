import { useEffect, useRef } from 'react';
import { toast } from 'sonner';

/** A one-off error, shown as the studio shows one: a toast that goes away by itself. */
export function toastError(message: string): void {
  toast.error(message);
}

// Lasting errors are shared by message text: panels that hold the same message show one toast.
// `holders` maps a message to the ids that hold it now. `closed` lists messages whose toast the
// user closed while they were held. `raised` tells a close by the user from a dismiss by us.
const holders = new Map<string, Set<string>>();
const closed = new Set<string>();
const raised = new Map<string, object>();
const toastId = (message: string) => `err:${message}`;

function take(id: string, message: string): void {
  const set = holders.get(message) ?? new Set<string>();
  const wasEmpty = set.size === 0;
  set.add(id);
  holders.set(message, set);
  if (!wasEmpty || closed.has(message)) return;
  const token = {};
  raised.set(message, token);
  toast.error(message, {
    id: toastId(message),
    duration: Infinity,
    // Only a close while the message is still held, and still this toast, counts as the user's.
    onDismiss: () => { if (holders.has(message) && raised.get(message) === token) closed.add(message); },
  });
}

function release(id: string, message: string): void {
  const set = holders.get(message);
  if (!set) return;
  set.delete(id);
  if (set.size > 0) return;
  holders.delete(message);
  closed.delete(message);
  raised.delete(message);
  toast.dismiss(toastId(message));
}

/** A lasting error. While `message` is set the toast stays, until the user closes it or every
 *  holder of that message lets go of it. The same message held by two panels is one toast, and
 *  closing it keeps it closed while either panel still holds it. The same message set again
 *  raises nothing; a new message replaces the old one. */
export function useErrorToast(id: string, message: string | null): void {
  const held = useRef<string | null>(null);
  useEffect(() => {
    if (message === held.current) return;
    if (held.current !== null) release(id, held.current);
    held.current = message;
    if (message !== null) take(id, message);
  }, [id, message]);
  // The panel going away lets go of its message.
  useEffect(() => () => {
    if (held.current !== null) release(id, held.current);
    held.current = null;
  }, [id]);
}
