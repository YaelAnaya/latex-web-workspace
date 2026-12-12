import { CLIENT_HEADER, CLIENT_KIND } from '@latexws/api-client';
import type * as PdfJsModule from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
// Worker bundled from node_modules by Vite (no CDN, TRD §6).
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

type PdfJs = typeof PdfJsModule;

let pdfjsPromise: Promise<PdfJs> | null = null;

/** Lazily loads PDF.js so it stays out of the initial bundle. */
export function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= import('pdfjs-dist').then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    return pdfjs;
  });
  return pdfjsPromise;
}

/**
 * PDF.js runtime data served from our origin by the `latexws:pdfjs-assets`
 * Vite plugin (dev middleware + emitted on build). No CDN: CMaps for CJK
 * text, standard fonts for PDFs that do not embed them, wasm decoders
 * (JPX/JBIG2) and the ICC profile.
 */
const assetBase = `${import.meta.env.BASE_URL.replace(/\/$/, '')}/pdfjs`;
export const PDFJS_ASSETS = {
  cMapUrl: `${assetBase}/cmaps/`,
  standardFontDataUrl: `${assetBase}/standard_fonts/`,
  wasmUrl: `${assetBase}/wasm/`,
  iccUrl: `${assetBase}/iccs/`,
} as const;

export interface PdfSource {
  /** Stable identity (artifact id); a new key triggers a candidate load. */
  key: string;
  url: string;
}

/**
 * `getDocument` parameters for an artifact PDF (no `url`).
 *
 * Deferred loading (NFR-03): `disableStream` stops PDF.js from reading the
 * whole file through its initial request in the background. With it, the
 * initial GET is cancelled once the headers show `Accept-Ranges` and only
 * the byte ranges the visible pages need are fetched; `disableAutoFetch`
 * keeps PDF.js from prefetching the remaining chunks afterwards. Measured on
 * a 100-page / 20 MB PDF: ~20 MB → under 1 MB downloaded to show page 1
 * (docs/PERFORMANCE.md).
 */
export const PDF_LOAD_OPTIONS = {
  isEvalSupported: false,
  enableXfa: false,
  // No credentials exist; Range/206 served by the API (TRD §6). Identify as the web client.
  withCredentials: false,
  httpHeaders: { [CLIENT_HEADER]: CLIENT_KIND },
  disableStream: true,
  disableAutoFetch: true,
  stopAtErrors: false,
  cMapUrl: PDFJS_ASSETS.cMapUrl,
  cMapPacked: true,
  standardFontDataUrl: PDFJS_ASSETS.standardFontDataUrl,
  wasmUrl: PDFJS_ASSETS.wasmUrl,
  iccUrl: PDFJS_ASSETS.iccUrl,
} as const;

/**
 * Loads a candidate PDF and validates it by fetching page 1. The caller
 * swaps the visible document only when this resolves (FR-07: a corrupt
 * PDF never replaces a valid view).
 */
export async function loadCandidatePdf(source: PdfSource, signal?: AbortSignal): Promise<PDFDocumentProxy> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ ...PDF_LOAD_OPTIONS, url: source.url });
  const abort = () => void task.destroy();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const doc = await task.promise;
    await doc.getPage(1);
    return doc;
  } catch (error) {
    void task.destroy();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}
