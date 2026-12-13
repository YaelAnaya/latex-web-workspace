import { describe, expect, it } from 'vitest';
import { sameCounts, scanCitations } from './cited';

describe('scanCitations', () => {
  it('counts keys of the whole cite family, with options and several keys', () => {
    const text = String.raw`See \citep{a}, \citet[p.~3]{a,b} and \parencite*[cf.][5]{c}. \nocite{*} \autocite{ d , a}`;
    expect([...scanCitations(text)]).toEqual([
      ['a', 3],
      ['b', 1],
      ['c', 1],
      ['d', 1],
    ]);
  });

  it('ignores comments and non-citation commands', () => {
    const text = String.raw`% \cite{commented}
Real \cite{real} 100\% \cite{after-escaped-percent} \citestyle{plain} \textbf{bold}`;
    expect([...scanCitations(text).keys()]).toEqual(['real', 'after-escaped-percent']);
  });
});

describe('sameCounts', () => {
  it('compares keys and counts', () => {
    expect(sameCounts(new Map([['a', 1]]), new Map([['a', 1]]))).toBe(true);
    expect(sameCounts(new Map([['a', 1]]), new Map([['a', 2]]))).toBe(false);
    expect(sameCounts(new Map([['a', 1]]), new Map())).toBe(false);
  });
});
