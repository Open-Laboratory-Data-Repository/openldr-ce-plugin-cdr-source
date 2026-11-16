import { bundles, type Locale } from '../i18n';
import { en } from './en';
import { fr } from './fr';
import { pt } from './pt';
import type { Guide } from './types';

export type { Guide } from './types';

export const guides: Record<Locale, Guide> = { en, fr, pt };

/** The page's own string for a control, in `locale`, as the guide quotes it. A string the page
 *  fills a value into is cut before that value, so "The check could not start: {error}" is
 *  quoted as "The check could not start". */
export function quote(locale: Locale, key: string): string {
  const text = bundles[locale][key] ?? bundles.en[key] ?? key;
  const at = text.indexOf('{');
  return at < 0 ? text : text.slice(0, at).replace(/[\s:]+$/u, '');
}
