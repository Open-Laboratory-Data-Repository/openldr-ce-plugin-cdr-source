import { useEffect, useState } from 'react';
import { Toaster as Sonner, type ToasterProps } from 'sonner';

/** Copied from openldr_ce apps/studio/src/components/ui/sonner.tsx. The one change: the studio
 *  reads `data-theme` on its own <html>; the host sets `data-openldr-theme` on this page's
 *  <html> (PluginFrame.tsx writes it, and the SDK bootstrap updates it when the theme changes). */
function useThemeAttr(): 'light' | 'dark' {
  const read = (): 'light' | 'dark' =>
    document.documentElement.getAttribute('data-openldr-theme') === 'light' ? 'light' : 'dark';
  const [theme, setTheme] = useState<'light' | 'dark'>(read);
  useEffect(() => {
    const obs = new MutationObserver(() => setTheme(read()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-openldr-theme'] });
    return () => obs.disconnect();
  }, []);
  return theme;
}

export function Toaster(props: ToasterProps) {
  const theme = useThemeAttr();
  return (
    <Sonner
      theme={theme}
      position="bottom-right"
      richColors
      closeButton
      {...props}
    />
  );
}
