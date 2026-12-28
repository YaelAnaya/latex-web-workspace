import type { EditorState } from '@codemirror/state';
import { COMMAND_CATALOGUE } from './catalogue';
import type { CommandDoc, Localized } from './types';

export type { CommandArgDoc, CommandDoc, Localized } from './types';

const cache = new Map<string, CommandDoc | null>();

/** Catalogue entry for `name` (with or without the backslash), or null. */
export function lookupCommand(name: string): CommandDoc | null {
  const key = name.startsWith('\\') ? name.slice(1) : name;
  const bare = key.endsWith('*') ? key.slice(0, -1) : key;
  let doc = cache.get(bare);
  if (doc === undefined) {
    const entry = Object.hasOwn(COMMAND_CATALOGUE, bare) ? COMMAND_CATALOGUE[bare] : undefined;
    doc = entry ? { ...entry, name: bare } : null;
    cache.set(bare, doc);
  }
  return doc;
}

/** Picks the UI language's text; English is the source language and the fallback. */
export function localize(text: Localized, language: string): string {
  return language.startsWith('es') ? text.es : text.en;
}

export interface CommandHit {
  doc: CommandDoc;
  /** Start of the backslash. */
  from: number;
  /** End of the command name, or of the hovered argument group. */
  to: number;
  /** Index into `doc.args` of the argument group under the position; -1 = the command name. */
  argIndex: number;
}

const COMMAND = /\\([A-Za-z@]+)\*?/g;
/** Bounds the per-line scan: hover runs on pointer moves. */
const MAX_LINE = 4000;

/** Balanced `[...]` / `{...}` groups right after a command, on the same line. */
function argGroups(text: string, start: number): { open: string; from: number; to: number }[] {
  const groups: { open: string; from: number; to: number }[] = [];
  let i = start;
  while (i < text.length && (text[i] === '[' || text[i] === '{')) {
    const open = text[i]!;
    const close = open === '[' ? ']' : '}';
    let depth = 0;
    let j = i;
    for (; j < text.length; j++) {
      const ch = text[j];
      if (ch === '\\') j++;
      else if (ch === open) depth++;
      else if (ch === close && --depth === 0) break;
    }
    if (j >= text.length) break;
    groups.push({ open, from: i, to: j + 1 });
    i = j + 1;
  }
  return groups;
}

/** Offset where an unescaped `%` starts a comment, or the line length. */
function commentStart(text: string): number {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '%') return i;
  }
  return text.length;
}

/**
 * The documented command under `pos`: on its name, or inside one of its
 * argument groups (matched to the signature — `[` fills optional arguments in
 * order, `{` required ones). Comments and undocumented commands give null.
 */
export function commandAt(state: EditorState, pos: number): CommandHit | null {
  const line = state.doc.lineAt(pos);
  if (line.length > MAX_LINE) return null;
  const text = line.text.slice(0, commentStart(line.text));
  const offset = pos - line.from;
  if (offset > text.length) return null;
  let hit: CommandHit | null = null;
  for (const match of text.matchAll(COMMAND)) {
    const start = match.index ?? 0;
    if (start > offset) break;
    const doc = lookupCommand(match[1]!);
    if (!doc) continue;
    const nameEnd = start + match[0].length;
    if (offset <= nameEnd) return { doc, from: line.from + start, to: line.from + nameEnd, argIndex: -1 };
    let optional = doc.args.findIndex((a) => a.optional);
    let required = doc.args.findIndex((a) => !a.optional);
    for (const group of argGroups(text, nameEnd)) {
      const index = group.open === '[' ? optional : required;
      if (index < 0) break;
      // Keep scanning: a command nested inside this argument (`\section{\emph{x}}`) is more specific.
      if (offset > group.from && offset < group.to) hit = { doc, from: line.from + start, to: line.from + group.to, argIndex: index };
      if (group.open === '[') optional = doc.args.findIndex((a, k) => k > optional && a.optional);
      else required = doc.args.findIndex((a, k) => k > required && !a.optional);
    }
  }
  return hit;
}

/** `\section[título corto]{título}` as plain text. */
export function signatureText(doc: CommandDoc, language: string): string {
  return `\\${doc.name}${doc.args.map((a) => (a.optional ? `[${localize(a.name, language)}]` : `{${localize(a.name, language)}}`)).join('')}`;
}
