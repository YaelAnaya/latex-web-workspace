import { describe, expect, it } from 'vitest';
import { applyFields, formFields } from './bibtex-fields';

const ENTRY = `@article{doe2020,
  title = {On {LaTeX} \\& more},
  author = "Doe, Jane",
  year = 2020,
  month = jan,
  note = "a" # b,
  x-custom = {kept}
}
`;

describe('bibtex fields', () => {
  it('lists the usual fields of the type and the ones the entry has', () => {
    const fields = formFields(ENTRY)!;
    expect(fields.map((f) => f.name)).toEqual(['title', 'author', 'year', 'journal', 'volume', 'number', 'pages', 'doi', 'url', 'month', 'note', 'x-custom']);
    expect(fields.find((f) => f.name === 'title')).toEqual({ name: 'title', value: 'On {LaTeX} \\& more', locked: false });
    expect(fields.filter((f) => f.locked).map((f) => f.name)).toEqual(['month', 'note']);
    expect(formFields('@book{b, date = {2020}}')!.map((f) => f.name)).not.toContain('year');
    expect(formFields('@article{a, title')).toBeNull();
  });

  it('rewrites only what changed', () => {
    expect(applyFields(ENTRY, { year: '2021' })).toBe(ENTRY.replace('2020,\n  month', '{2021},\n  month'));
    expect(applyFields(ENTRY, {})).toBe(ENTRY);
  });

  it('adds and removes fields, also in an entry of one line', () => {
    const out = applyFields(ENTRY, { author: '', journal: 'Food & Drugs', url: 'https://x.org/a_b?c=1&d=2' })!;
    expect(out).not.toContain('author');
    expect(out).toContain('x-custom = {kept},\n  journal = {Food \\& Drugs},\n  url = {https://x.org/a_b?c=1&d=2},\n}');
    expect(formFields(out)).not.toBeNull();
    expect(formFields(applyFields('@misc{a}', { title: 'T' })!)![0]!.value).toBe('T');
    expect(applyFields('@misc{a, title={x}, year={1}}', { title: '', year: '' })).toBe('@misc{a,}');
  });

  it('refuses unpaired braces', () => {
    expect(applyFields(ENTRY, { title: 'a } b' })).toBeNull();
    expect(applyFields(ENTRY, { title: 'a \\' })).toBeNull();
  });
});
