import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Toaster } from '@/components/ui/sonner';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { toast } from 'sonner';
import { toastError, useErrorToast } from './notify';
import { pressOutside } from './testing/ui';

// Layer proven here: the toast module and the Toaster in jsdom. Not proven: the look in a live
// CE iframe, or the host theme reaching the toast.

function Lasting({ message }: { message: string | null }) {
  useErrorToast('x', message);
  return null;
}

const shown = () => document.querySelectorAll('[data-sonner-toast]');
// Waits inside act, so the Toaster's own updates in that time do not warn.
const settle = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

describe('notify', () => {
  afterEach(() => act(() => { toast.dismiss(); }));

  it('toastError shows its message, and shows it again after the first closes', async () => {
    render(<Toaster />);
    act(() => toastError('A'));
    await waitFor(() => expect(screen.getByText('A')).toBeTruthy());
    act(() => { toast.dismiss(); });
    await waitFor(() => expect(screen.queryByText('A')).toBeNull());
    act(() => toastError('A'));
    await waitFor(() => expect(screen.getByText('A')).toBeTruthy());
  });

  it('useErrorToast raises one toast for a message set again', async () => {
    const { rerender } = render(<><Toaster /><Lasting message="B" /></>);
    await waitFor(() => expect(screen.getByText('B')).toBeTruthy());
    rerender(<><Toaster /><Lasting message="B" /></>);
    await waitFor(() => expect(screen.getAllByText('B')).toHaveLength(1));
    expect(shown()).toHaveLength(1);
  });

  it('shows a changed message, and removes the toast when the message is null', async () => {
    const { rerender } = render(<><Toaster /><Lasting message="B" /></>);
    await waitFor(() => expect(screen.getByText('B')).toBeTruthy());
    rerender(<><Toaster /><Lasting message="C" /></>);
    await waitFor(() => expect(screen.getByText('C')).toBeTruthy());
    rerender(<><Toaster /><Lasting message={null} /></>);
    await waitFor(() => expect(screen.queryByText('C')).toBeNull());
  });

  it('keeps a lasting toast closed when the same message is set again', async () => {
    const { rerender } = render(<><Toaster /><Lasting message="B" /></>);
    await waitFor(() => expect(screen.getByText('B')).toBeTruthy());
    fireEvent.click(document.querySelector('[data-close-button]')!);
    await waitFor(() => expect(screen.queryByText('B')).toBeNull());
    rerender(<><Toaster /><Lasting message="B" /></>);
    await settle(30);
    expect(screen.queryByText('B')).toBeNull();
  });

  it('shows the toast again when the same message is dropped and set again while the old one closes', async () => {
    const { rerender } = render(<><Toaster /><Lasting message="R" /></>);
    await waitFor(() => expect(screen.getByText('R')).toBeTruthy());
    rerender(<><Toaster /><Lasting message={null} /></>);
    await settle(100);
    rerender(<><Toaster /><Lasting message="R" /></>);
    await settle(400);
    expect(screen.getAllByText('R')).toHaveLength(1);
    expect(shown()).toHaveLength(1);
  });

  it('dismisses its lasting toast when the component goes away', async () => {
    const { rerender } = render(<><Toaster /><Lasting message="B" /></>);
    await waitFor(() => expect(screen.getByText('B')).toBeTruthy());
    rerender(<Toaster />);
    await waitFor(() => expect(screen.queryByText('B')).toBeNull());
  });

  it('falls back to the light theme when the host has set none', async () => {
    document.documentElement.removeAttribute('data-openldr-theme');
    render(<Toaster />);
    act(() => toastError('T'));
    await waitFor(() => expect(document.querySelector('[data-sonner-toaster]')?.getAttribute('data-sonner-theme')).toBe('light'));
  });

  it('reads the theme from the attribute the host sets on the page root', async () => {
    document.documentElement.setAttribute('data-openldr-theme', 'light');
    render(<Toaster />);
    act(() => toastError('T'));
    await waitFor(() => expect(document.querySelector('[data-sonner-toaster]')?.getAttribute('data-sonner-theme')).toBe('light'));
    // The Toaster hears the change from a MutationObserver, a microtask later: wait for it inside act.
    await act(async () => { document.documentElement.setAttribute('data-openldr-theme', 'dark'); await Promise.resolve(); });
    await waitFor(() => expect(document.querySelector('[data-sonner-toaster]')?.getAttribute('data-sonner-theme')).toBe('dark'));
    await act(async () => { document.documentElement.removeAttribute('data-openldr-theme'); await Promise.resolve(); });
  });

  describe('a toast over an open sheet', () => {
    function Open({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
      useErrorToast('x', 'K');
      return (
        <Sheet open onOpenChange={onOpenChange}>
          <SheetContent data-testid="sheet" aria-describedby={undefined}><SheetTitle>Sheet</SheetTitle></SheetContent>
        </Sheet>
      );
    }

    it('takes pointer events, though the sheet turns them off on the page body', async () => {
      render(<Toaster />);
      act(() => toastError('P'));
      await waitFor(() => expect(screen.getByText('P')).toBeTruthy());
      expect((document.querySelector('[data-sonner-toaster]') as HTMLElement).style.pointerEvents).toBe('auto');
    });

    it('closes the toast, and keeps the sheet open, when its close button is pressed', async () => {
      const onOpenChange = vi.fn();
      render(<><Toaster /><Open onOpenChange={onOpenChange} /></>);
      await waitFor(() => expect(screen.getByText('K')).toBeTruthy());
      // Radix starts listening for a press outside a tick after the sheet opens.
      await settle(10);
      act(() => pressOutside(document.querySelector('[data-sonner-toast] [data-close-button]') as HTMLElement));
      await waitFor(() => expect(screen.queryByText('K')).toBeNull());
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(screen.getByTestId('sheet')).toBeTruthy();
    });

    it('still closes the sheet on a press outside both', async () => {
      const onOpenChange = vi.fn();
      render(<><Toaster /><Open onOpenChange={onOpenChange} /></>);
      await waitFor(() => expect(screen.getByText('K')).toBeTruthy());
      await settle(10);
      act(() => pressOutside(document.body));
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  describe('one toast for one message', () => {
    function Two({ a, b }: { a: string | null; b: string | null }) {
      useErrorToast('a', a);
      useErrorToast('b', b);
      return null;
    }

    it('shows one toast for two holders of the same message', async () => {
      render(<><Toaster /><Two a="S" b="S" /></>);
      await waitFor(() => expect(screen.getByText('S')).toBeTruthy());
      await settle(30);
      expect(shown()).toHaveLength(1);
    });

    it('keeps the toast while one holder drops it, and removes it when both have', async () => {
      const { rerender } = render(<><Toaster /><Two a="S" b="S" /></>);
      await waitFor(() => expect(screen.getByText('S')).toBeTruthy());
      rerender(<><Toaster /><Two a={null} b="S" /></>);
      await settle(30);
      expect(screen.getByText('S')).toBeTruthy();
      rerender(<><Toaster /><Two a={null} b={null} /></>);
      await waitFor(() => expect(screen.queryByText('S')).toBeNull());
    });

    it('shows two toasts for two different messages', async () => {
      render(<><Toaster /><Two a="S" b="U" /></>);
      await waitFor(() => expect(screen.getByText('U')).toBeTruthy());
      expect(screen.getByText('S')).toBeTruthy();
      expect(shown()).toHaveLength(2);
    });

    it('keeps a closed shared toast closed while either holder holds it, and shows it again once both let go', async () => {
      const { rerender } = render(<><Toaster /><Two a="S" b="S" /></>);
      await waitFor(() => expect(screen.getByText('S')).toBeTruthy());
      fireEvent.click(document.querySelector('[data-close-button]')!);
      await waitFor(() => expect(screen.queryByText('S')).toBeNull());
      rerender(<><Toaster /><Two a={null} b="S" /></>);
      rerender(<><Toaster /><Two a="S" b="S" /></>);
      await settle(30);
      expect(screen.queryByText('S')).toBeNull();
      rerender(<><Toaster /><Two a={null} b={null} /></>);
      rerender(<><Toaster /><Two a="S" b={null} /></>);
      await waitFor(() => expect(screen.getByText('S')).toBeTruthy());
    });
  });
});
