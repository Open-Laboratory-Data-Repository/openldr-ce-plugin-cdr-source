// Copied from openldr_ce apps/studio/src/lib/cn.ts at CE commit f324cc1b.
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** Merge class names with clsx + tailwind-merge (later Tailwind utilities win). */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
