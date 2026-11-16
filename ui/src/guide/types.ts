// The shape of the guide on the Guide tab. Each language (en.ts, fr.ts, pt.ts) exports one
// Guide with the same sections, in the same order, with the same number of steps in each.
// guide.test.ts checks that.

/** A piece of a line. A plain string is text. `ui` quotes the page's own string for a control,
 *  read from i18n.ts in the same language, and is drawn in bold. `studio` names a control of the
 *  studio itself, and must appear in the page's own advice (source.none, source.checkFailed).
 *  `see` jumps to another section of the guide. `code` is a value to type. */
export type Part = string | { ui: string } | { studio: string } | { see: string; text: string } | { code: string };

export type Line = Part[];

export interface Term { term: Line; text: Line }

/** A block of a section: numbered steps, a list of terms with one sentence each, a paragraph,
 *  or the expected result of the steps. */
export type Block = { steps: Line[] } | { terms: Term[] } | { para: Line } | { result: Line };

export interface Section {
  /** The same in every language. The task list jumps to it. */
  id: string;
  title: string;
  lead?: string;
  blocks: Block[];
}

export interface Guide {
  title: string;
  summary: string;
  /** The name of the task list beside the text. */
  tasksLabel: string;
  /** The words before an expected result, such as "Expected result". */
  resultLabel: string;
  sections: Section[];
}
