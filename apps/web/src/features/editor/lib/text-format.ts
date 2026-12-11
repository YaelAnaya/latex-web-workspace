import type { Eol } from '@/lib/api-contract';

export const BOM = '﻿';

export interface TextFormat {
  eol: Eol;
  bom: boolean;
}

export interface DecodedText extends TextFormat {
  /** LF-only text without BOM — what CodeMirror holds. */
  text: string;
  /** EOL used when serialising; for MIXED this is the dominant one. */
  saveEol: 'LF' | 'CRLF';
}

/** Counts LF, CRLF and lone CR terminators. */
export function countLineEndings(text: string): { lf: number; crlf: number; cr: number } {
  let lf = 0;
  let crlf = 0;
  let cr = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13) {
      if (text.charCodeAt(i + 1) === 10) {
        crlf++;
        i++;
      } else cr++;
    } else if (c === 10) lf++;
  }
  return { lf, crlf, cr };
}

export function detectEol(text: string): Eol {
  const { lf, crlf, cr } = countLineEndings(text);
  const kinds = [lf > 0, crlf > 0, cr > 0].filter(Boolean).length;
  if (kinds > 1 || cr > 0) return 'MIXED';
  return crlf > 0 ? 'CRLF' : 'LF';
}

/**
 * Normalises disk text for the editor: strips a leading BOM and converts
 * every line terminator to LF, remembering the original format so that
 * `serializeText` can re-apply it on save.
 */
export function decodeText(raw: string, hint?: Partial<TextFormat>): DecodedText {
  const hasBom = raw.startsWith(BOM);
  const body = hasBom ? raw.slice(1) : raw;
  const eol = hint?.eol ?? detectEol(body);
  const counts = countLineEndings(body);
  const saveEol: 'LF' | 'CRLF' = eol === 'CRLF' || (eol === 'MIXED' && counts.crlf > counts.lf + counts.cr) ? 'CRLF' : 'LF';
  return {
    text: body.replace(/\r\n?/g, '\n'),
    eol,
    bom: hint?.bom ?? hasBom,
    saveEol,
  };
}

/** Re-applies the remembered EOL/BOM to LF editor text. */
export function serializeText(lfText: string, format: Pick<DecodedText, 'bom' | 'saveEol'>): string {
  const body = format.saveEol === 'CRLF' ? lfText.replace(/\r?\n/g, '\r\n') : lfText;
  return format.bom ? BOM + body : body;
}

/**
 * MIXED files cannot round-trip through an LF buffer; the UI must ask for
 * confirmation before saving (TRD §3: no rewrite of mixed EOL without it).
 */
export function saveRequiresConfirmation(format: Pick<DecodedText, 'eol'>): boolean {
  return format.eol === 'MIXED';
}

/** UTF-8 bytes exactly as they would be written to disk. */
export function encodeForDisk(lfText: string, format: Pick<DecodedText, 'bom' | 'saveEol'>): Uint8Array {
  return new TextEncoder().encode(serializeText(lfText, format));
}

/** Decodes disk bytes keeping the BOM visible to decodeText (TextDecoder strips it by default). */
export function decodeBytes(bytes: Uint8Array): DecodedText {
  return decodeText(new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(bytes));
}

/** `diskHash = SHA256(exact bytes)` (TRD §3), lowercase hex. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Hash the buffer would have on disk after save — compare with the base hash. */
export function diskHashOf(lfText: string, format: Pick<DecodedText, 'bom' | 'saveEol'>): Promise<string> {
  return sha256Hex(encodeForDisk(lfText, format));
}
