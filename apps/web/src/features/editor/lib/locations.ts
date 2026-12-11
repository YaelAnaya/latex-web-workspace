import type { LspLocation } from './lsp-adapter';

/** Groups locations by file, in first-seen order. */
export function groupByPath(locations: readonly LspLocation[]): [string, LspLocation[]][] {
  const groups = new Map<string, LspLocation[]>();
  for (const location of locations) {
    const list = groups.get(location.path) ?? [];
    list.push(location);
    groups.set(location.path, list);
  }
  for (const list of groups.values()) list.sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
  return [...groups.entries()];
}
