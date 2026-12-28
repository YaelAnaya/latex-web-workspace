import { describe, expect, it } from 'vitest';
import type { ImportItem } from '@/lib/api-contract';
import { chosenKeys, landedReferences, planMove, removalRanges } from './move';

const A = '@article{a2020,\n  title = {A},\n  journal = {J},\n}';
const B = '@book{b2021,\n  title = {B},\n  month = jan,\n  year = 2021,\n}';
const item = (citekey: string, status: ImportItem['status'], existingId: string | null = null, reason: ImportItem['reason'] = null): ImportItem => ({ citekey, entryType: 'article', title: null, status, existingId, reason });

describe('planMove', () => {
  it('takes every plain entry, in file order, with its place in the file', () => {
    const text = `% header\n${A}\n\n${B}\n`;
    const plan = planMove([{ path: 'refs.bib', text }]);
    expect(plan.staying).toEqual([]);
    expect(plan.candidates).toEqual([
      { path: 'refs.bib', key: 'a2020', start: text.indexOf('@article'), end: text.indexOf('@article') + A.length, text: A },
      { path: 'refs.bib', key: 'b2021', start: text.indexOf('@book'), end: text.indexOf('@book') + B.length, text: B },
    ]);
    // Bare numbers and the standard month macros are not abbreviations.
    expect(plan.payload).toBe(`${A}\n\n${B}\n`);
  });

  it('leaves behind what would not mean the same in the library, each with its reason', () => {
    const macro = '@article{m1,\n  journal = jgr,\n}';
    const joined = '@article{m2,\n  journal = "Journal of " # jgr,\n}';
    const child = '@inproceedings{c1,\n  crossref = {p1},\n}';
    const again = '@misc{A2020,\n  title = {Other},\n}';
    const plan = planMove([
      { path: 'one.bib', text: `@string{jgr = "J. Geophys. Res."}\n${macro}\n${joined}\n${A}\n` },
      { path: 'two.bib', text: `${child}\n${again}\n` },
    ]);
    expect(plan.candidates.map((c) => c.key)).toEqual(['a2020']);
    expect(plan.staying).toEqual([
      { path: 'one.bib', key: 'm1', reason: 'macro' },
      { path: 'one.bib', key: 'm2', reason: 'macro' },
      { path: 'two.bib', key: 'c1', reason: 'crossref' },
      { path: 'two.bib', key: 'A2020', reason: 'duplicate' },
    ]);
  });

  it('has nothing to send when no entry can move', () => {
    expect(planMove([{ path: 'x.bib', text: 'only a comment\n' }])).toEqual({ candidates: [], staying: [], payload: '' });
  });
});

describe('what the review moves', () => {
  const items = [item('New1', 'new'), item('same', 'identical', 'r1'), item('clash', 'conflict', 'r2', 'citekey'), item('other', 'conflict', 'r3', 'doi'), item('twice', 'conflict', null, 'citekey')];

  it('new and identical entries always; a conflict only when replaced; a repeat in the payload never', () => {
    expect([...chosenKeys(items, { clash: 'skip', other: 'skip' })]).toEqual(['new1', 'same']);
    expect([...chosenKeys(items, { clash: 'replace', other: 'replace', twice: 'replace' })]).toEqual(['new1', 'same', 'clash', 'other']);
  });

  it('uses only what the library reports as identical after the import', () => {
    const after = [item('New1', 'identical', 'r9'), item('same', 'identical', 'r1'), item('clash', 'conflict', 'r2', 'citekey'), item('gone', 'new')];
    const landed = landedReferences(after, new Set(['new1', 'same', 'clash', 'gone']));
    expect([...landed]).toEqual([
      ['new1', 'r9'],
      ['same', 'r1'],
    ]);
  });
});

describe('removalRanges', () => {
  it('removes each entry with the blank space after it, and nothing else', () => {
    const text = `% Books\n${B}\n\n% Articles\n${A}\n\n${B.replace('b2021', 'c2022')}\n`;
    const entries = planMove([{ path: 'r.bib', text }]).candidates;
    const cut = (keys: string[]) => {
      let out = text;
      for (const { from, to } of removalRanges(text, entries.filter((e) => keys.includes(e.key))).reverse()) out = out.slice(0, from) + out.slice(to);
      return out;
    };
    expect(cut(['a2020'])).toBe(`% Books\n${B}\n\n% Articles\n${B.replace('b2021', 'c2022')}\n`);
    expect(cut(['b2021'])).toBe(`% Books\n% Articles\n${A}\n\n${B.replace('b2021', 'c2022')}\n`);
    expect(cut(['c2022', 'b2021', 'a2020'])).toBe('% Books\n% Articles\n');
    expect(removalRanges(text, [])).toEqual([]);
  });
});
