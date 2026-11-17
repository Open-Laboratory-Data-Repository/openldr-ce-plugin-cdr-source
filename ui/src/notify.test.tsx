import { act, render, screen, waitFor } from '@testing-library/react';
import { Toaster } from '@/components/ui/sonner';
import { toast } from 'sonner';
import { toastError, useErrorToast } from './notify';

// Layer proven here: the toast module and the Toaster in jsdom. Not proven: the look in a live
// CE iframe, or the host theme reaching the toast.

function Lasting({ message }: { message: string | null }) {
  useErrorToast('x', message);
  return null;
}

const shown = () => document.querySelectorAll('[data-sonner-toast]');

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

  it('reads the theme from the attribute the host sets on the page root', async () => {
    document.documentElement.setAttribute('data-openldr-theme', 'light');
    render(<Toaster />);
    act(() => toastError('T'));
    await waitFor(() => expect(document.querySelector('[data-sonner-toaster]')?.getAttribute('data-sonner-theme')).toBe('light'));
    act(() => document.documentElement.setAttribute('data-openldr-theme', 'dark'));
    await waitFor(() => expect(document.querySelector('[data-sonner-toaster]')?.getAttribute('data-sonner-theme')).toBe('dark'));
    document.documentElement.removeAttribute('data-openldr-theme');
  });
});
