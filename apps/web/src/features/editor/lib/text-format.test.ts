/// <reference types="node" />
import { webcrypto } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  BOM,
  decodeBytes,
  decodeText,
  detectEol,
  diskHashOf,
  encodeForDisk,
  saveRequiresConfirmation,
  serializeText,
  sha256Hex,
} from './text-format';

// jsdom may not expose SubtleCrypto; use Node's WebCrypto in tests.
if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

const enc = new TextEncoder();

describe('EOL/BOM preservation', () => {
  const cases: [string, string][] = [
    ['LF', 'a\nb\n'],
    ['CRLF', 'a\r\nb\r\n'],
    ['BOM+LF', `${BOM}\\documentclass{article}\n`],
    ['BOM+CRLF with Unicode', `${BOM}Título 😀\r\n\\section{Ñ}\r\n`],
    ['no trailing newline', 'only line'],
    ['empty', ''],
  ];

  it.each(cases)('round-trips %s byte-for-byte', (_name, original) => {
    const bytes = enc.encode(original);
    const decoded = decodeBytes(bytes);
    expect(decoded.text).not.toContain('\r');
    expect(decoded.text.startsWith(BOM)).toBe(false);
    expect(encodeForDisk(decoded.text, decoded)).toEqual(bytes);
  });

  it('re-applies CRLF and BOM to text edited in the LF buffer', () => {
    const decoded = decodeText(`${BOM}a\r\nb\r\n`);
    expect(decoded).toMatchObject({ text: 'a\nb\n', eol: 'CRLF', bom: true, saveEol: 'CRLF' });
    const edited = decoded.text.replace('b', 'b\nc');
    expect(serializeText(edited, decoded)).toBe(`${BOM}a\r\nb\r\nc\r\n`);
  });

  it('detects MIXED and requires confirmation before unifying', () => {
    const decoded = decodeText('a\r\nb\r\nc\nd\r\n');
    expect(decoded.eol).toBe('MIXED');
    expect(decoded.saveEol).toBe('CRLF'); // dominant
    expect(saveRequiresConfirmation(decoded)).toBe(true);
    expect(detectEol('a\rb')).toBe('MIXED'); // lone CR is never silently kept
    expect(detectEol('x')).toBe('LF');
  });

  it('honours server-provided eol/bom hints', () => {
    const decoded = decodeText('a\nb', { eol: 'CRLF', bom: true });
    expect(serializeText(decoded.text, decoded)).toBe(`${BOM}a\r\nb`);
  });

  it('computes the disk hash of exact bytes (SHA-256 hex)', async () => {
    const original = `${BOM}x\r\n`;
    const decoded = decodeText(original);
    const expected = await sha256Hex(enc.encode(original));
    expect(await diskHashOf(decoded.text, decoded)).toBe(expected);
    expect(await sha256Hex(enc.encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('rejects invalid UTF-8 instead of silently replacing bytes', () => {
    expect(() => decodeBytes(new Uint8Array([0xff, 0xfe, 0x00]))).toThrow();
  });
});
