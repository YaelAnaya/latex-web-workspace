/**
 * In-page instrumentation, installed with `page.addInitScript` before the app boots.
 *
 * All times are `performance.now()` of the page (ms since navigation start). A "painted" mark is
 * taken in a task posted from the next `requestAnimationFrame` after the DOM condition becomes
 * true, i.e. after that frame's style/layout/paint work: a close, slightly pessimistic stand-in
 * for "visible on screen".
 *
 *  - marks.tree      explorer shows ≥ `treeItems` rows
 *  - marks.pdf1      page 1 of the PDF has its canvas rendered (its text layer is filled after
 *                    `render()` resolves)
 *  - lsp             WebSocket `/lsp` traffic: request → response round trips per method, status
 *                    messages (ready time), socket creation time
 *  - longTasks/loaf  `longtask` and `long-animation-frame` entries
 *  - keys            per-keystroke latency (see `startKeyProbe`)
 */
import type { Page } from '@playwright/test';

export interface ProbeConfig {
  treeItems?: number;
  pdf?: boolean;
}

export interface LspRtt {
  method: string;
  ms: number;
}

export interface PerfState {
  marks: Record<string, number>;
  lsp: { sockets: number[]; status: Array<{ t: number; state: string }>; rtt: LspRtt[] };
  longTasks: Array<{ start: number; duration: number }>;
  loaf: Array<{ start: number; duration: number; blocking: number }>;
  keys: { samples: Array<{ dom: number; frame: number }>; events: Array<{ name: string; duration: number; processing: number }> };
}

export async function installProbes(page: Page, config: ProbeConfig = {}): Promise<void> {
  await page.addInitScript((cfg: ProbeConfig) => {
    const w = window as unknown as { __perf: PerfState; __perfResetMark: (name: string) => void };
    const perf: PerfState = {
      marks: {},
      lsp: { sockets: [], status: [], rtt: [] },
      longTasks: [],
      loaf: [],
      keys: { samples: [], events: [] },
    };
    w.__perf = perf;

    /* ----- painted marks ----- */
    const inFlight = new Set<string>();
    const paintedMark = (name: string) => {
      inFlight.add(name);
      requestAnimationFrame(() => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          perf.marks[name] ??= performance.now();
          inFlight.delete(name);
        };
        channel.port2.postMessage(0);
      });
    };
    const checks: Array<[string, () => boolean]> = [];
    if (cfg.treeItems) {
      const want = cfg.treeItems;
      checks.push(['tree', () => document.querySelectorAll('[role="tree"] [role="treeitem"]').length >= want]);
    }
    if (cfg.pdf) checks.push(['pdf1', () => document.querySelector('[data-page-number="1"] .pdf-text-layer > *') !== null]);
    const evaluate = () => {
      for (const [name, ok] of checks) if (!(name in perf.marks) && !inFlight.has(name) && ok()) paintedMark(name);
    };
    w.__perfResetMark = (name: string) => {
      delete perf.marks[name];
      evaluate();
    };
    if (checks.length) new MutationObserver(evaluate).observe(document, { childList: true, subtree: true });

    /* ----- LSP WebSocket ----- */
    const Native = window.WebSocket;
    class ProbedWebSocket extends Native {
      private readonly lsp: boolean;
      private readonly sent = new Map<number | string, { method: string; t: number }>();
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        this.lsp = /\/lsp(\?|$)/.test(String(url));
        if (!this.lsp) return;
        perf.lsp.sockets.push(performance.now());
        this.addEventListener('message', (event: MessageEvent) => {
          try {
            const message = JSON.parse(String(event.data)) as { type?: string; state?: string; requestId?: number | string };
            if (message.type === 'status' && message.state) perf.lsp.status.push({ t: performance.now(), state: message.state });
            if (message.type === 'response' && message.requestId !== undefined) {
              const request = this.sent.get(message.requestId);
              if (request) {
                this.sent.delete(message.requestId);
                perf.lsp.rtt.push({ method: request.method, ms: performance.now() - request.t });
              }
            }
          } catch {
            /* not JSON */
          }
        });
      }
      override send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
        if (this.lsp && typeof data === 'string') {
          try {
            const message = JSON.parse(data) as { requestId?: number | string; method?: string };
            if (message.requestId !== undefined && message.method) this.sent.set(message.requestId, { method: message.method, t: performance.now() });
          } catch {
            /* not JSON */
          }
        }
        super.send(data);
      }
    }
    window.WebSocket = ProbedWebSocket as unknown as typeof WebSocket;

    /* ----- main-thread blocking ----- */
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) perf.longTasks.push({ start: e.startTime, duration: e.duration });
      }).observe({ type: 'longtask', buffered: true });
    } catch {
      /* unsupported */
    }
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          const blocking = (e as unknown as { blockingDuration?: number }).blockingDuration ?? 0;
          perf.loaf.push({ start: e.startTime, duration: e.duration, blocking });
        }
      }).observe({ type: 'long-animation-frame', buffered: true });
    } catch {
      /* unsupported */
    }
  }, config);
}

export async function perfState(page: Page): Promise<PerfState> {
  return page.evaluate(() => (window as unknown as { __perf: PerfState }).__perf);
}

/** Waits for `marks[name]` and returns it (ms since navigation start). */
export async function waitMark(page: Page, name: string, timeoutMs = 60_000): Promise<number> {
  const handle = await page.waitForFunction((n) => (window as unknown as { __perf: PerfState }).__perf.marks[n] ?? null, name, { timeout: timeoutMs, polling: 50 });
  return (await handle.jsonValue()) as number;
}

/**
 * Keystroke → visual update probe on the editor content.
 *
 * For each printable `keydown` (event.timeStamp = when the input event was created), the first
 * DOM mutation of `.cm-content` afterwards is the editor showing the character (`dom`); `frame`
 * is taken in a task posted from the next animation frame callback, after the browser ran that
 * frame's rendering steps, so it includes the wait for the frame and CodeMirror's own measure
 * cycle. Event Timing `keydown`/`keypress`/`input` entries (Chromium reports only those ≥ 16 ms)
 * are collected as a cross-check: their `duration` runs from the event to the next paint.
 */
export async function startKeyProbe(page: Page): Promise<void> {
  await page.evaluate(() => {
    const perf = (window as unknown as { __perf: PerfState }).__perf;
    perf.keys = { samples: [], events: [] };
    const flag = window as unknown as { __keyProbe?: boolean };
    if (flag.__keyProbe) return; // listeners already installed: only the arrays were reset
    flag.__keyProbe = true;
    const content = document.querySelector('#editor-tabpanel .cm-content');
    if (!content) throw new Error('editor not found');
    let pending: { t0: number; seen: boolean } | null = null;
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) pending = { t0: event.timeStamp, seen: false };
      },
      true,
    );
    new MutationObserver(() => {
      const p = pending;
      if (!p || p.seen) return;
      p.seen = true;
      const dom = performance.now() - p.t0;
      requestAnimationFrame(() => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => perf.keys.samples.push({ dom, frame: performance.now() - p.t0 });
        channel.port2.postMessage(0);
      });
    }).observe(content, { childList: true, subtree: true, characterData: true });
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (!['keydown', 'keypress', 'keyup', 'beforeinput', 'input'].includes(e.name)) continue;
          const t = e as PerformanceEventTiming;
          perf.keys.events.push({ name: e.name, duration: e.duration, processing: t.processingEnd - t.processingStart });
        }
      }).observe({ type: 'event', durationThreshold: 16 } as PerformanceObserverInit);
    } catch {
      /* unsupported */
    }
  });
}
