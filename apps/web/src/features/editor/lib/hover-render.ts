/**
 * Renders LSP hover contents as DOM using a small, safe markdown subset
 * (TRD §4/§8): paragraphs, fenced/indented code, inline code, **bold**,
 * *italic* or _italic_, headings (as bold lines) and bullet and numbered lists.
 *
 * Every piece of text goes through `textContent` / text nodes — no
 * `innerHTML`, no links, no images, no attributes from the payload — so a
 * `<script>` or `<img onerror>` in the hover is displayed literally.
 */

export const HOVER_KINDS = { MARKDOWN: 'markdown', PLAINTEXT: 'plaintext' } as const;
export type HoverKind = (typeof HOVER_KINDS)[keyof typeof HOVER_KINDS];

const MAX_HOVER_CHARS = 20_000;

/** Appends inline markdown (code, bold, italic) as text nodes/elements. */
export function appendInline(parent: HTMLElement, text: string): void {
  const doc = parent.ownerDocument;
  // Tokens: `code`, **bold**, __bold__, *em*, _em_ (no nesting beyond one level).
  const pattern = /(`+)([\s\S]*?)\1|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|(?<![\w\\])_([^_\s][^_]*)_(?!\w)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) parent.appendChild(doc.createTextNode(unescapeMarkdown(text.slice(last, index))));
    if (match[1] !== undefined) {
      const code = doc.createElement('code');
      code.textContent = match[2] ?? '';
      parent.appendChild(code);
    } else if (match[3] !== undefined || match[4] !== undefined) {
      const strong = doc.createElement('strong');
      strong.textContent = unescapeMarkdown(match[3] ?? match[4] ?? '');
      parent.appendChild(strong);
    } else {
      const em = doc.createElement('em');
      em.textContent = unescapeMarkdown(match[5] ?? match[6] ?? '');
      parent.appendChild(em);
    }
    last = index + match[0].length;
  }
  if (last < text.length) parent.appendChild(doc.createTextNode(unescapeMarkdown(text.slice(last))));
}

/** Removes markdown backslash escapes (`\*` → `*`) but keeps TeX commands (`\section`). */
function unescapeMarkdown(text: string): string {
  return text.replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, '$1');
}

export function renderHoverContent(contents: string, kind: HoverKind | string, doc: Document = document): HTMLElement {
  const root = doc.createElement('div');
  root.className = 'cm-lsp-hover';
  const text = contents.length > MAX_HOVER_CHARS ? `${contents.slice(0, MAX_HOVER_CHARS)}…` : contents;
  if (kind !== HOVER_KINDS.MARKDOWN) {
    const pre = doc.createElement('pre');
    pre.textContent = text;
    root.appendChild(pre);
    return root;
  }

  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let paragraph: string[] = [];
  let list: HTMLElement | null = null;

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    const p = doc.createElement('p');
    appendInline(p, paragraph.join(' '));
    root.appendChild(p);
    paragraph = [];
  };
  const closeList = () => {
    list = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*(```|~~~)\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      flushParagraph();
      closeList();
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(fence[1]!)) body.push(lines[i++]!);
      const pre = doc.createElement('pre');
      const code = doc.createElement('code');
      code.textContent = body.join('\n');
      pre.appendChild(code);
      root.appendChild(pre);
      continue;
    }
    if (line.trim() === '' ) {
      flushParagraph();
      closeList();
      continue;
    }
    if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) {
      flushParagraph();
      closeList();
      root.appendChild(doc.createElement('hr'));
      continue;
    }
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      closeList();
      const p = doc.createElement('p');
      const strong = doc.createElement('strong');
      appendInline(strong, heading[1] ?? '');
      p.appendChild(strong);
      root.appendChild(p);
      continue;
    }
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      flushParagraph();
      if (!list) {
        list = doc.createElement(/^\s*\d/.test(line) ? 'ol' : 'ul');
        root.appendChild(list);
      }
      const li = doc.createElement('li');
      appendInline(li, item[1] ?? '');
      list.appendChild(li);
      continue;
    }
    if (/^( {4}|\t)/.test(line) && paragraph.length === 0) {
      closeList();
      const body: string[] = [line.replace(/^( {4}|\t)/, '')];
      while (i + 1 < lines.length && /^( {4}|\t)/.test(lines[i + 1]!)) body.push(lines[++i]!.replace(/^( {4}|\t)/, ''));
      const pre = doc.createElement('pre');
      const code = doc.createElement('code');
      code.textContent = body.join('\n');
      pre.appendChild(code);
      root.appendChild(pre);
      continue;
    }
    closeList();
    paragraph.push(line.trim());
  }
  flushParagraph();
  return root;
}
