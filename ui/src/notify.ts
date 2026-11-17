import { useEffect, useRef } from 'react';
import { toast } from 'sonner';

/** A one-off error, shown as the studio shows one: a toast that goes away by itself. */
export function toastError(message: string): void {
  toast.error(message);
}

/** A lasting error. While `message` is set the toast stays, until it is closed or `message`
 *  becomes null. The same message set again raises nothing; a new message replaces the old one. */
export function useErrorToast(id: string, message: string | null): void {
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (message === last.current) return;
    last.current = message;
    if (message === null) toast.dismiss(id);
    else toast.error(message, { id, duration: Infinity });
  }, [id, message]);
  // The panel going away takes its toast with it.
  useEffect(() => () => { toast.dismiss(id); }, [id]);
}
