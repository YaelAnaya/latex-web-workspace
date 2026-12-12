import { describe, expect, it } from 'vitest';
import { PDF_LOAD_OPTIONS } from './pdfjs';

describe('PDF_LOAD_OPTIONS (NFR-03 deferred loading)', () => {
  it('loads by byte ranges only: no background stream of the whole file, no prefetch', () => {
    // Without disableStream PDF.js keeps reading the initial GET to the end: a 20 MB PDF was
    // downloaded in full to show page 1 (docs/PERFORMANCE.md).
    expect(PDF_LOAD_OPTIONS.disableStream).toBe(true);
    expect(PDF_LOAD_OPTIONS.disableAutoFetch).toBe(true);
  });

  it('keeps the hardening flags', () => {
    expect(PDF_LOAD_OPTIONS.isEvalSupported).toBe(false);
    expect(PDF_LOAD_OPTIONS.enableXfa).toBe(false);
    expect(PDF_LOAD_OPTIONS.withCredentials).toBe(false);
  });
});
