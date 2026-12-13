import { describe, expect, it } from 'vitest';
import { formatAuthors, plainText, withPeriod } from './format';

describe('formatAuthors', () => {
  it('keeps one or two authors as written', () => {
    expect(formatAuthors('Donald E. Knuth')).toBe('Donald E. Knuth');
    expect(formatAuthors('Jane Doe and Juan Pérez')).toBe('Jane Doe & Juan Pérez');
  });

  it('abbreviates more than two authors (or "others") to "Surname et al."', () => {
    expect(formatAuthors('Ashish Vaswani and Noam Shazeer and Niki Parmar')).toBe('Vaswani et al.');
    expect(formatAuthors('Vaswani, Ashish and Shazeer, Noam and Parmar, Niki')).toBe('Vaswani et al.');
    expect(formatAuthors('Jane Doe and others')).toBe('Doe et al.');
  });

  it('returns null without authors', () => {
    expect(formatAuthors(null)).toBeNull();
    expect(formatAuthors('')).toBeNull();
  });
});

describe('withPeriod', () => {
  it('only adds a period when the text does not end a sentence', () => {
    expect(withPeriod('Attention')).toBe('Attention.');
    expect(withPeriod('Is it?')).toBe('Is it?');
  });
});

describe('plainText', () => {
  it('turns logo macros into words and drops braces', () => {
    expect(plainText('The {\\TeX}book')).toBe('The TeXbook');
    expect(plainText('{\\LaTeX}: A Document Preparation System')).toBe('LaTeX: A Document Preparation System');
    // The server already strips protective braces: "The \TeXbook" must keep "book".
    expect(plainText('The \\TeXbook')).toBe('The TeXbook');
  });
});
