import type { LspCompletionItem } from './lsp-adapter';

/**
 * Command completions are only offered for named commands (`\section`,
 * `\@ifnextchar`, `\section*`). Control symbols — a backslash plus one
 * non-letter (`\"`, `\#`, `\&`, `\\`, `\,`, `\$`) — are typed directly and
 * only add noise to the list, so they are dropped. texlab sends command
 * labels with or without the leading backslash; both forms are handled.
 */
const NAMED_COMMAND = /^\\?[A-Za-z@]+\*?$/;

export function isCompletableCommand(name: string): boolean {
  return NAMED_COMMAND.test(name);
}

/** True when an item should be shown; non-command items (environments, keys, files…) pass through. */
export function isCompletableItem(item: Pick<LspCompletionItem, 'label' | 'kind'>): boolean {
  const looksLikeCommand = item.kind === 'command' || item.label.startsWith('\\');
  return !looksLikeCommand || isCompletableCommand(item.label);
}
