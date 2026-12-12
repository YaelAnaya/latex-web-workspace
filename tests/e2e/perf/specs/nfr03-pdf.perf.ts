/**
 * NFR-03: first-page render p95 ≤ 1.5 s for a valid 100-page / ~20 MB PDF; the rest deferred.
 *
 * The fixture is a real build (pdfLaTeX, 100 pages, one ~200 KB incompressible image per page).
 * Each sample is a fresh browser context (empty HTTP cache) opening the workspace:
 *  - `fromPdfRequestMs`: first request for the PDF bytes → page 1 painted (PDF.js open + page 1).
 *  - `fromNavigationMs`: navigation start → page 1 painted (SPA boot, artifact lookup included).
 * Deferred rendering evidence: pages with a `[data-page-number]` element / a sized canvas after
 * the view settled, and the bytes the browser downloaded for the PDF versus its size.
 */
import { setPreferences, test, expect } from '../../support/fixtures';
import { writeBigPdfProject } from '../fixtures';
import { installProbes, waitMark } from '../probes';
import { record, summarize } from '../report';
import { generatedProject, sleep, timedBuild } from '../support';

const SAMPLES = Number(process.env.PERF_PDF_SAMPLES ?? 20);

test('NFR-03 first page of a 100-page / 20 MB PDF', async ({ browser }) => {
  const { project } = await generatedProject('perf-bigpdf', (dir) => writeBigPdfProject(dir));
  const build = await timedBuild(project.id);

  const fromRequest: number[] = [];
  const fromNavigation: number[] = [];
  const bytes: number[] = [];
  const mounted: number[] = [];
  const painted: number[] = [];
  const requests: number[] = [];
  const ranged: number[] = [];
  const rangedBytes: number[] = [];
  let pdfSize = 0;
  let totalPages = 0;
  for (let i = 0; i < SAMPLES; i++) {
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL!, viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await setPreferences(page);
    await installProbes(page, { pdf: true });
    // Bytes that actually reached the renderer, per request (CDP), so a cancelled stream counts
    // what arrived rather than its Content-Length.
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    const pdfRequests = new Map<string, { ranged: boolean; bytes: number }>();
    cdp.on('Network.requestWillBeSent', (e) => {
      if (/\/artifacts\/[^/]+\/pdf/.test(e.request.url)) pdfRequests.set(e.requestId, { ranged: Object.keys(e.request.headers).some((h) => h.toLowerCase() === 'range'), bytes: 0 });
    });
    cdp.on('Network.dataReceived', (e) => {
      const r = pdfRequests.get(e.requestId);
      if (r) r.bytes += e.dataLength;
    });
    page.on('response', (response) => {
      const total = /\/(\d+)$/.exec(response.headers()['content-range'] ?? '')?.[1];
      if (total && /\/artifacts\/[^/]+\/pdf/.test(response.url())) pdfSize = Number(total);
    });
    await page.goto(`/projects/${project.id}`);
    const pdf1 = await waitMark(page, 'pdf1', 60_000);
    const firstRequest = await page.evaluate(() => {
      const entries = performance.getEntriesByType('resource').filter((e) => /\/artifacts\/[^/]+\/pdf/.test(e.name));
      return entries.length ? Math.min(...entries.map((e) => e.startTime)) : null;
    });
    expect(firstRequest, 'PDF request seen in resource timing').not.toBeNull();
    fromNavigation.push(pdf1);
    fromRequest.push(pdf1 - firstRequest!);
    await sleep(2500); // let anything that is going to load, load
    const counts = await page.evaluate(() => ({
      mounted: document.querySelectorAll('[data-page-number]').length,
      painted: Array.from(document.querySelectorAll<HTMLCanvasElement>('[data-page-number] canvas')).filter((c) => c.width > 0).length,
      total: Number(/\/\s*(\d+)/.exec(document.querySelector('section[aria-label="PDF"] label')?.textContent ?? '')?.[1] ?? 0),
    }));
    mounted.push(counts.mounted);
    painted.push(counts.painted);
    totalPages = counts.total || totalPages;
    const list = [...pdfRequests.values()];
    bytes.push(list.reduce((sum, r) => sum + r.bytes, 0));
    rangedBytes.push(list.filter((r) => r.ranged).reduce((sum, r) => sum + r.bytes, 0));
    requests.push(list.length);
    ranged.push(list.filter((r) => r.ranged).length);
    await context.close();
  }
  if (!pdfSize) pdfSize = Number(build.build.pdfBytes ?? 0);

  record(
    'NFR-03',
    {
      target: 'first page painted p95 ≤ 1,500 ms; other pages deferred',
      pdf: { pages: totalPages, bytes: pdfSize, buildWallMs: build.wallMs, buildRunMs: build.runMs },
      fromPdfRequestMs: summarize(fromRequest),
      fromNavigationMs: summarize(fromNavigation),
      pagesMountedAfterSettle: summarize(mounted),
      canvasesPaintedAfterSettle: summarize(painted),
      bytesDownloaded: summarize(bytes),
      pdfRequests: summarize(requests),
      rangeRequests: summarize(ranged),
      rangeRequestBytes: summarize(rangedBytes),
      viewport: '1440×900, PDF pane at its default width, zoom fit-width',
    },
    browser.version(),
  );
});
