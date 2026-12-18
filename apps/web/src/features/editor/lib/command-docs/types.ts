/**
 * Documentation for LaTeX commands shown in the editor's hover card and
 * completion info pane. texlab's hover does not document commands, so the
 * app ships its own curated catalogue (see `catalogue.ts`).
 */

export interface Localized {
  es: string;
  en: string;
}

export const COMMAND_MODES = { TEXT: 'text', MATH: 'math', ANY: 'any', PREAMBLE: 'preamble' } as const;
export type CommandMode = (typeof COMMAND_MODES)[keyof typeof COMMAND_MODES];

export interface CommandArgDoc {
  name: Localized;
  /** `[...]` argument; required `{...}` otherwise. */
  optional?: true;
  description: Localized;
}

export interface CommandDocEntry {
  /** `latex` for the kernel; otherwise the package that defines the command (`amsmath`, `graphicx`…). */
  package: string;
  /** In signature order: optional and required arguments as they are written. */
  args: readonly CommandArgDoc[];
  /** One sentence, ending with a period. */
  summary: Localized;
  /** Optional second paragraph: usage advice or pitfalls. */
  details?: Localized;
  /** A short, valid usage snippet that contains the command. */
  example: string;
  mode: CommandMode;
  /** What the starred form changes, when it exists. */
  starred?: Localized;
}

export interface CommandDoc extends CommandDocEntry {
  /** Command name without the backslash. */
  name: string;
}
