import { describe, expect, it } from 'vitest';
import { isValidRelativePath, slugify } from './paths';
import { safeRedirect } from './safe-redirect';

describe('relative path pre-validation', () => {
  it.each(['paper', 'theses/2026/thesis', 'tésis-ñ'])('accepts %s', (p) => expect(isValidRelativePath(p)).toBe(true));
  it.each(['', '/abs', '../up', 'a/../b', 'a//b', '.git', 'a/.latexws', 'C:/x', 'a\\b', 'nul\0'])('rejects %j', (p) =>
    expect(isValidRelativePath(p)).toBe(false),
  );
  it.each(['a/b\u200cc', '\u202e.git', '.git\ufeff', 'x\u{e0001}y', 'a\u00adb'])(
    'rejects invisible characters %j',
    (p) => expect(isValidRelativePath(p)).toBe(false),
  );
  it('slugifies names', () => expect(slugify('Mi Artículo: Versión 2')).toBe('mi-articulo-version-2'));
});

describe('safeRedirect', () => {
  it.each([
    ['/projects/1', '/projects/1'],
    ['//evil.com', '/projects'],
    ['/\\evil.com', '/projects'],
    ['https://evil.com', '/projects'],
    ['/login?redirect=/x', '/projects'],
    [42, '/projects'],
  ])('%j → %s', (input, expected) => expect(safeRedirect(input)).toBe(expected));
});
