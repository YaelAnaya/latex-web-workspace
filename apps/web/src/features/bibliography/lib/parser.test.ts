import { describe, expect, it } from 'vitest';
import { parseBibtex, type Span } from './parser';

type Pair = [number, number];

interface FixtureField {
  name: string;
  range: Pair;
  nameRange: Pair;
  valueRange: Pair;
  value: string;
  plain: string;
}

interface FixtureEntry {
  type: string;
  key: string;
  range: Pair;
  keyRange: Pair;
  fields: FixtureField[];
}

interface FixtureWarning {
  code: string;
  range: Pair;
  line: number;
}

interface Fixture {
  name: string;
  description: string;
  input: string;
  expected: { entries: FixtureEntry[]; warnings: FixtureWarning[] };
}

// The same files run in apps/api (test_bibliography_parser.py): parser parity.
const modules = import.meta.glob<Fixture>('../../../../../../tests/fixtures/bibtex/*.json', { eager: true, import: 'default' });
const fixtures = Object.values(modules);

const pair = (s: Span): Pair => [s.start, s.end];

describe('BibTeX parser (shared fixtures)', () => {
  it('finds the shared fixtures', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(20);
  });

  it.each(fixtures.map((f) => [f.name, f] as const))('%s', (_name, fixture) => {
    const result = parseBibtex(fixture.input);
    const actual = {
      entries: result.entries.map((e) => ({
        type: e.type,
        key: e.key,
        range: pair(e.range),
        keyRange: pair(e.keyRange),
        fields: e.fields.map((f) => ({
          name: f.name,
          range: pair(f.range),
          nameRange: pair(f.nameRange),
          valueRange: pair(f.valueRange),
          value: f.value,
          plain: f.plain,
        })),
      })),
      warnings: result.warnings.map((w) => ({ code: w.code, range: pair(w.range), line: w.line })),
    };
    expect(actual).toEqual(fixture.expected);

    // Self-consistency: ranges really slice the input.
    for (const entry of result.entries) {
      expect(fixture.input.charAt(entry.range.start)).toBe('@');
      expect(fixture.input.slice(entry.keyRange.start, entry.keyRange.end)).toBe(entry.key);
      for (const field of entry.fields) {
        expect(fixture.input.slice(field.valueRange.start, field.valueRange.end)).toBe(field.value);
        expect(fixture.input.slice(field.nameRange.start, field.nameRange.end).toLowerCase()).toBe(field.name);
      }
    }
  });
});
