import { describe, expect, it } from 'vitest';

import { COMMAND_CATALOGUE } from './catalogue';
import { COMMAND_MODES } from './types';
import type { Localized } from './types';

const MODES: readonly string[] = Object.values(COMMAND_MODES);
const entries = Object.entries(COMMAND_CATALOGUE);

const expectLocalized = (value: Localized | undefined, where: string) => {
  expect(value, where).toBeDefined();
  expect(value!.es.trim(), `${where} (es)`).not.toBe('');
  expect(value!.en.trim(), `${where} (en)`).not.toBe('');
};

describe('COMMAND_CATALOGUE', () => {
  it('covers at least 140 commands', () => {
    expect(entries.length).toBeGreaterThanOrEqual(140);
  });

  describe.each(entries)('\\%s', (name, entry) => {
    it('uses a letters-only key', () => {
      expect(name).toMatch(/^[A-Za-z]+$/);
    });

    it('declares a package and a valid mode', () => {
      expect(entry.package.trim()).not.toBe('');
      expect(MODES).toContain(entry.mode);
    });

    it('has a one-sentence summary in both languages', () => {
      expectLocalized(entry.summary, 'summary');
      for (const text of [entry.summary.es, entry.summary.en]) {
        expect(text.endsWith('.')).toBe(true);
        expect(text.length).toBeLessThanOrEqual(110);
      }
    });

    it('documents every argument in both languages', () => {
      for (const [index, arg] of entry.args.entries()) {
        expectLocalized(arg.name, `args[${index}].name`);
        expectLocalized(arg.description, `args[${index}].description`);
      }
    });

    it('localizes details and starred form when present', () => {
      if (entry.details) expectLocalized(entry.details, 'details');
      if (entry.starred) expectLocalized(entry.starred, 'starred');
    });

    it('has an example that uses the command', () => {
      expect(entry.example).toContain(`\\${name}`);
    });
  });
});
