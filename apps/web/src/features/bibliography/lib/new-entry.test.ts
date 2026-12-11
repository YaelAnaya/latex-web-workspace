import { describe, expect, it } from 'vitest';
import { bracesBalanced, escapeBibtexText } from './escape';
import {
  ENTRY_ERROR,
  ENTRY_TYPE,
  emptyDraft,
  hasErrors,
  planEntryInsertion,
  serializeEntry,
  validateDraft,
  type EntryDraft,
} from './new-entry';
import { parseBibtex } from './parser';

const article = (over: Partial<EntryDraft['fields']> = {}, key = 'newkey'): EntryDraft => ({
  type: ENTRY_TYPE.ARTICLE,
  key,
  fields: {
    author: { value: 'Ada Lovelace & Co', raw: false },
    title: { value: '100% of R_0: a #1 $ guide', raw: false },
    journal: { value: 'Journal of Tests', raw: false },
    year: { value: '2024', raw: false },
    ...over,
  },
});

describe('escapeBibtexText', () => {
  it('escapes % & # _ $ and the commands for \\ ~ ^', () => {
    expect(escapeBibtexText('100% R&D #1 a_b $5')).toBe('100\\% R\\&D \\#1 a\\_b \\$5');
    expect(escapeBibtexText('a\\b ~ ^')).toBe('a\\textbackslash{}b \\textasciitilde{} \\textasciicircum{}');
  });

  it('keeps balanced braces and neutralises unbalanced ones', () => {
    expect(escapeBibtexText('The {LaTeX} book')).toBe('The {LaTeX} book');
    expect(escapeBibtexText('a { b')).toBe('a \\textbraceleft{} b');
    expect(escapeBibtexText('a } b')).toBe('a \\textbraceright{} b');
    expect(escapeBibtexText('} a {')).toBe('\\textbraceright{} a \\textbraceleft{}');
  });

  it('collapses whitespace and keeps Unicode', () => {
    expect(escapeBibtexText('  Juan\n  Pérez\t ')).toBe('Juan Pérez');
  });

  it('always produces balanced braces', () => {
    for (const sample of ['{', '}', '}{', '{{}', 'a}b{c', '\\{', '{\\}']) expect(bracesBalanced(escapeBibtexText(sample))).toBe(true);
  });
});

describe('validateDraft', () => {
  const none = new Set<string>();

  it('requires a key and the required fields per type', () => {
    const errors = validateDraft(emptyDraft(ENTRY_TYPE.BOOK), none);
    expect(errors.key).toBe(ENTRY_ERROR.KEY_EMPTY);
    expect(Object.keys(errors.fields).sort()).toEqual(['author', 'publisher', 'title', 'year']);
    expect(validateDraft(emptyDraft(ENTRY_TYPE.ARTICLE), none).fields).toHaveProperty('journal');
    expect(hasErrors(validateDraft(article(), none))).toBe(false);
  });

  it('rejects invalid and duplicate keys case-insensitively within the indexed set', () => {
    expect(validateDraft(article({}, 'has space'), none).key).toBe(ENTRY_ERROR.KEY_INVALID);
    expect(validateDraft(article({}, 'a,b'), none).key).toBe(ENTRY_ERROR.KEY_INVALID);
    expect(validateDraft(article({}, 'Knuth1984'), new Set(['knuth1984'])).key).toBe(ENTRY_ERROR.KEY_DUPLICATE);
  });

  it('rejects unbalanced raw values but not unbalanced text values', () => {
    expect(validateDraft(article({ title: { value: 'a {', raw: true } }), none).fields.title).toBe(ENTRY_ERROR.FIELD_UNBALANCED);
    expect(validateDraft(article({ title: { value: 'a {', raw: false } }), none).fields.title).toBeUndefined();
  });
});

describe('serializeEntry', () => {
  it('writes aligned fields, escapes text values and honours raw', () => {
    const text = serializeEntry(article({ journal: { value: '\\emph{J}.\\ Tests', raw: true }, volume: { value: '7', raw: false } }));
    expect(text).toBe(
      [
        '@article{newkey,',
        '  author  = {Ada Lovelace \\& Co},',
        '  title   = {100\\% of R\\_0: a \\#1 \\$ guide},',
        '  journal = {\\emph{J}.\\ Tests},',
        '  year    = {2024},',
        '  volume  = {7},',
        '}',
      ].join('\n'),
    );
  });

  it('round-trips through the parser with ranges matching the text', () => {
    const text = serializeEntry(article());
    const { entries, warnings } = parseBibtex(text);
    expect(warnings).toEqual([]);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.key).toBe('newkey');
    expect(entries[0]?.range).toEqual({ start: 0, end: text.length });
    expect(entries[0]?.fields.map((f) => f.name)).toEqual(['author', 'title', 'journal', 'year']);
  });
});

describe('planEntryInsertion', () => {
  it('appends with one blank line and leaves existing text alone', () => {
    const entry = '@misc{k,\n}';
    expect(planEntryInsertion({ length: 0, tail: '' }, entry)).toMatchObject({ from: 0, insert: `${entry}\n`, entryStart: 0, entryEnd: entry.length });
    expect(planEntryInsertion({ length: 10, tail: 'x}' }, entry).insert).toBe(`\n\n${entry}\n`);
    expect(planEntryInsertion({ length: 10, tail: '}\n' }, entry).insert).toBe(`\n${entry}\n`);
    expect(planEntryInsertion({ length: 10, tail: '\n\n' }, entry).insert).toBe(`${entry}\n`);
    const plan = planEntryInsertion({ length: 10, tail: '}\n' }, entry);
    expect(plan).toMatchObject({ from: 10, entryStart: 11, entryEnd: 11 + entry.length });
  });
});
