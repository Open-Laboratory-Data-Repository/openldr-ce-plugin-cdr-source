// Copied from openldr_ce apps/studio/src/components/ui/switch.tsx, which has no Radix dependency, with
// one addition: an `id`, so a label can name it. The page resolves @/ to ui/src, as the studio does.
import { cn } from '@/lib/cn';

export interface SwitchProps {
  id?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  'aria-label'?: string;
  'data-testid'?: string;
}

/** Minimal accessible toggle switch, no external dependency. */
export function Switch({ id, checked, onCheckedChange, disabled, ...rest }: SwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={rest['aria-label']}
      data-testid={rest['data-testid']}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        // 36x20 track. The thumb is absolutely positioned (left) rather than translated:
        // Tailwind v4 maps translate-x to the `translate` property and the flex base offset
        // left the thumb mid-track. The off state uses --muted-foreground, which reads on the page in both themes
        // (--input is the host's faint border colour). The thumb is --background, so it follows the theme.
        'relative inline-block h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        disabled && 'cursor-not-allowed opacity-50',
        checked ? 'bg-primary' : 'bg-muted-foreground',
      )}
    >
      <span
        className={cn(
          // White 16px thumb, 2px inset top and bottom, and at each end (left 2px to 18px = 36-16-2).
          'pointer-events-none absolute top-0.5 h-4 w-4 rounded-full bg-background shadow-sm ring-1 ring-border transition-all duration-150',
          checked ? 'left-[18px]' : 'left-0.5',
        )}
      />
    </button>
  );
}
