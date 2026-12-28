import { loadPdfJs, PDF_LOAD_OPTIONS } from '@/features/viewer/lib/pdfjs';

/**
 * Text of a PDF's first page and of its metadata, to recognise the article. Empty when it cannot be
 * read (encrypted, scanned, damaged): the file name can still match, and the server checks the file.
 */
export async function readPdfText(file: Blob): Promise<string> {
  try {
    const pdfjs = await loadPdfJs();
    const task = pdfjs.getDocument({ ...PDF_LOAD_OPTIONS, data: new Uint8Array(await file.arrayBuffer()) });
    try {
      const doc = await task.promise;
      const content = await (await doc.getPage(1)).getTextContent();
      const page = content.items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join('');
      const { info } = await doc.getMetadata();
      const metadata = Object.values(info).filter((value) => typeof value === 'string');
      return [page, ...metadata].join('\n');
    } finally {
      void task.destroy();
    }
  } catch {
    return '';
  }
}
