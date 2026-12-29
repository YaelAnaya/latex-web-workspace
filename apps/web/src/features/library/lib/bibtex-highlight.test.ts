import { describe, expect, it } from 'vitest';
import { entryFolds, highlightBibtex, lineValue } from './bibtex-highlight';

const TEXT = '@article{doe2024,\n  title = {A {B} c},\n  year = 2024,\n}\n@string{x = "y"}';

describe('bibtex-highlight', () => {
  it('keeps the text exactly, line by line', () => {
    expect(highlightBibtex(TEXT).map((line) => line.map((token) => token.text).join(''))).toEqual(TEXT.split('\n'));
    expect(highlightBibtex(TEXT).flat().some((token) => token.className)).toBe(true);
  });
  it('folds whole entries only', () => expect(entryFolds(TEXT.split('\n'))).toEqual(new Map([[0, 3]])));
  it('copies the value of a line', () => expect(TEXT.split('\n').map(lineValue)).toEqual(['doe2024', 'A {B} c', '2024', null, null]));
});
