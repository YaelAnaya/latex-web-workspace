/**
 * A passage of a PDF page, kept as its text and the text around it (ADR-0017). It is compared
 * without white space, because the text layer of another copy may break its lines elsewhere.
 */
export interface TextAnchor {
  quote: string;
  prefix: string;
  suffix: string;
}

const CONTEXT = 40;
export const squash = (text: string) => text.replace(/\s+/g, '');

interface Place {
  node: Text;
  offset: number;
}

/** The characters of the layer that are not white space, each with its place. */
function characters(container: Node): { text: string; places: Place[] } {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let text = '';
  const places: Place[] = [];
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    for (let offset = 0; offset < node.data.length; offset++) {
      const ch = node.data.charAt(offset);
      if (/\s/.test(ch)) continue;
      text += ch;
      places.push({ node, offset });
    }
  }
  return { text, places };
}

const commonEnd = (a: string, b: string) => {
  let n = 0;
  while (n < a.length && n < b.length && a.at(-1 - n) === b.at(-1 - n)) n++;
  return n;
};
const commonStart = (a: string, b: string) => {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
};

/** Where the passage is; among equal ones, the one whose surroundings agree most. */
export function locateAnchor(container: Node, anchor: TextAnchor): Range | null {
  const quote = squash(anchor.quote);
  if (!quote) return null;
  const { text, places } = characters(container);
  const prefix = squash(anchor.prefix);
  const suffix = squash(anchor.suffix);
  let best = -1;
  let bestScore = -1;
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) {
    const end = at + quote.length;
    const score = commonEnd(text.slice(Math.max(0, at - prefix.length), at), prefix) + commonStart(text.slice(end, end + suffix.length), suffix);
    if (score > bestScore) [best, bestScore] = [at, score];
  }
  if (best < 0) return null;
  const from = places[best]!;
  const to = places[best + quote.length - 1]!;
  const range = document.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset + 1);
  return range;
}

/** The text of a range as it reads: a line break of the layer is a space. */
function readable(range: Range): string {
  let out = '';
  const walk = (node: Node) => {
    if (node.nodeName === 'BR') out += ' ';
    else if (node.nodeType === Node.TEXT_NODE) out += (node as Text).data;
    else node.childNodes.forEach(walk);
  };
  walk(range.cloneContents());
  return out.replace(/\s+/g, ' ');
}

/** The selected passage of one page, or null when it is empty or leaves the page. */
export function describeRange(container: Node, range: Range): TextAnchor | null {
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return null;
  const quote = readable(range).trim();
  if (!quote) return null;
  const around = document.createRange();
  around.selectNodeContents(container);
  around.setEnd(range.startContainer, range.startOffset);
  const prefix = readable(around).slice(-CONTEXT);
  around.selectNodeContents(container);
  around.setStart(range.endContainer, range.endOffset);
  return { quote, prefix, suffix: readable(around).slice(0, CONTEXT) };
}
