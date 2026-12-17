import { useEffect, useState } from 'react';
import { artifactPdfUrl } from './api';
import { loadCandidatePdf } from './lib/pdfjs';

export interface FirstPage {
  src: string;
  pages: number;
}

/** Rendered first pages by artifact id: an artifact never changes, so one render per session is enough. */
const cache = new Map<string, FirstPage>();
const inflight = new Map<string, Promise<FirstPage>>();
/** Rendered width in CSS px; drawn at 2× for sharp thumbnails. */
const WIDTH = 120;

async function renderFirstPage(projectId: string, artifactId: string): Promise<FirstPage> {
  const doc = await loadCandidatePdf({ key: artifactId, url: artifactPdfUrl(projectId, artifactId) });
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: (WIDTH * 2) / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
    return { src: canvas.toDataURL('image/png'), pages: doc.numPages };
  } finally {
    void doc.destroy();
  }
}

/** First page + page count of a project's latest PDF (cached by artifact). */
export function useFirstPage(projectId: string, artifactId: string | null | undefined): FirstPage | null {
  const [loaded, setLoaded] = useState<{ id: string; page: FirstPage } | null>(null);
  useEffect(() => {
    if (!artifactId || cache.has(artifactId)) return;
    let alive = true;
    let task = inflight.get(artifactId);
    if (!task) {
      task = renderFirstPage(projectId, artifactId);
      inflight.set(artifactId, task);
    }
    task
      .then((page) => {
        cache.set(artifactId, page);
        if (alive) setLoaded({ id: artifactId, page });
      })
      .catch(() => undefined)
      .finally(() => inflight.delete(artifactId));
    return () => {
      alive = false;
    };
  }, [projectId, artifactId]);
  if (!artifactId) return null;
  return cache.get(artifactId) ?? (loaded?.id === artifactId ? loaded.page : null);
}
