import { describe, expect, it } from 'vitest';
import { convertCitations } from './citation-formats';
import { splitBibtex } from './import-draft';

const RIS = `TY  - JOUR
AU  - García, Ana
AU  - Doe, John
TI  - Quantization & pruning for
  edge devices: 50% smaller
JO  - Journal of Tests
PY  - 2023/05/01
VL  - 7
IS  - 2
SP  - 10
EP  - 19
DO  - https://doi.org/10.1000/ABC_1
ER  -

TY  - CONF
AU  - García, Ana
TI  - Second
T2  - Proc. of Tests
PY  - 2024
ER  -
TY  - PAT
TI  - A patent
ER  -
`;

describe('convertCitations', () => {
  it('reads RIS with wrapped lines, page ranges and special characters', () => {
    const { bibtex, lossy } = convertCitations(RIS)!;
    const { entries, malformed } = splitBibtex(bibtex);
    expect([entries.length, malformed, lossy]).toEqual([3, [], 1]);
    expect(entries[0]).toBe(`@article{garcia2023quantization,
  author = {García, Ana and Doe, John},
  title = {Quantization \\& pruning for edge devices: 50\\% smaller},
  journal = {Journal of Tests},
  year = {2023},
  volume = {7},
  number = {2},
  pages = {10--19},
  doi = {10.1000/ABC_1},
}`);
    expect(entries[1]).toContain('@inproceedings{garcia2024second,');
    expect(entries[1]).toContain('booktitle = {Proc. of Tests}');
    expect(entries[2]).toContain('@misc{patent,');
  });

  it('keeps the key of a RIS record, but not a record number', () => {
    const record = (id: string) => `TY  - JOUR\nID  - ${id}\nAU  - Doe, Jane\nTI  - Second paper\nPY  - 2024\nER  -\n`;
    const { bibtex } = convertCitations(['doe2024edge', '85123456', 'two words'].map(record).join(''))!;
    expect(splitBibtex(bibtex).entries.map((e) => /\{([^,]+),/.exec(e)![1])).toEqual(['doe2024edge', 'doe2024second', 'doe2024second-2']);
  });

  it('reads CSL-JSON, keeps its keys and tells repeated ones apart', () => {
    const item = { id: 'doe2020', type: 'article-journal', title: 'A {weird} title', author: [{ family: 'Doe', given: 'Jane' }, { literal: 'A Lab' }], 'container-title': 'J. X', issued: { 'date-parts': [[2020, 3]] }, page: '1–9', DOI: '10.1/x' };
    const { bibtex, lossy } = convertCitations(JSON.stringify([item, item, { ...item, id: 'http://zotero.org/1', type: 'song' }]))!;
    const { entries } = splitBibtex(bibtex);
    expect(entries.map((e) => /\{([^,]+),/.exec(e)![1])).toEqual(['doe2020', 'doe2020-2', 'doe2020weird']);
    expect(entries[0]).toContain('author = {Doe, Jane and {A Lab}}');
    expect(entries[0]).toContain('title = {A weird title}');
    expect(entries[0]).toContain('pages = {1--9}');
    expect(lossy).toBe(1);
  });

  it('leaves everything else alone', () => {
    for (const text of ['@article{a, title={x}}', 'https://doi.org/10.1/x', '{"a": 1}', '[{"type": ', 'TY']) expect(convertCitations(text)).toBeNull();
  });
});
