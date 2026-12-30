/**
 * Reference from a link (ADR-0009): turn a pasted URL, DOI or arXiv id into BibTeX.
 *
 * The browser asks the DOI registries directly (Crossref, then DataCite; both send CORS headers),
 * so the API keeps no route to the Internet. Publisher pages are never fetched: sites such as
 * IEEE Xplore and Scopus refuse non-browser clients, so a link is only usable when the DOI can be
 * derived from the URL itself. For the rest there is the bookmarklet (`bookmarklet.ts`), which
 * reads the DOI on the page the user has open.
 */
import { parseBibtex, type BibField } from '@/features/bibliography/lib/parser';
import { fold } from './reference';

export const LINK_ERROR = {
  /** Nothing recognisable in the text. */
  UNKNOWN: 'unknown',
  /** The site does not expose the DOI in its URL and blocks reading its pages. */
  BLOCKED_IEEE: 'blocked-ieee',
  BLOCKED_SCOPUS: 'blocked-scopus',
  /** No registry knows the DOI. */
  NOT_FOUND: 'not-found',
  /** Offline, blocked by the network, or timed out. */
  NETWORK: 'network',
  /** A registry answered with an unexpected status. */
  SERVICE: 'service',
} as const;
export type LinkErrorCode = (typeof LINK_ERROR)[keyof typeof LINK_ERROR];

export class LinkError extends Error {
  readonly code: LinkErrorCode;
  constructor(code: LinkErrorCode) {
    super(code);
    this.name = 'LinkError';
    this.code = code;
  }
}

export type LinkTarget =
  | { kind: 'doi'; doi: string }
  /** Elsevier article id (ScienceDirect): Crossref maps it to a DOI. */
  | { kind: 'pii'; pii: string }
  | { kind: 'error'; code: LinkErrorCode };

/** How many links one paste may resolve (each is one or two requests to a public registry). */
export const MAX_LINKS = 25;
const TIMEOUT_MS = 15_000;
const CROSSREF = 'https://api.crossref.org';
const DATACITE = 'https://api.datacite.org';
/** DOI prefixes registered with DataCite, asked there first to save a request. */
const DATACITE_PREFIXES = ['10.48550/', '10.5281/'];

const DOI = /10\.\d{4,9}\/[^\s"<>]+/;
const ARXIV_ID = /(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})/;
/** What publishers append after the DOI in an article URL. */
const URL_SUFFIX = /(?:\/(?:full|pdf|epdf|abstract|html|meta|fulltext|figures|references|citations)|\.pdf|\.html)$/i;

function cleanDoi(raw: string): string {
  let doi = raw.replace(/[.,;:)\]}'"]+$/, '');
  for (let previous = ''; previous !== doi; ) {
    previous = doi;
    doi = doi.replace(URL_SUFFIX, '');
  }
  return doi;
}

const arxivDoi = (id: string) => `10.48550/arXiv.${id}`;

function toUrl(text: string): URL | null {
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : /^[\w-]+(\.[\w-]+)+\//.test(text) ? `https://${text}` : null;
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** What a pasted text points at. Pure: no request is made. */
export function parseLink(input: string): LinkTarget {
  const text = input.trim();
  if (!text) return { kind: 'error', code: LINK_ERROR.UNKNOWN };

  const arxivRaw = new RegExp(`^arxiv:\\s*${ARXIV_ID.source}(?:v\\d+)?$`, 'i').exec(text);
  if (arxivRaw) return { kind: 'doi', doi: arxivDoi(arxivRaw[1]!) };

  // A bare DOI first: `10.1109/x` would otherwise read as a host and a path.
  const bare = new RegExp(`^(?:doi:\\s*)?(${DOI.source})$`, 'i').exec(text);
  if (bare) return { kind: 'doi', doi: cleanDoi(bare[1]!) };

  const url = toUrl(text);
  if (!url) {
    const doi = DOI.exec(text);
    return doi ? { kind: 'doi', doi: cleanDoi(doi[0]) } : { kind: 'error', code: LINK_ERROR.UNKNOWN };
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const path = decode(url.pathname);
  const inPath = DOI.exec(path);
  if (inPath) return { kind: 'doi', doi: cleanDoi(inPath[0]) };
  for (const value of url.searchParams.values()) {
    const inQuery = new RegExp(`^(?:doi:|https?://(?:dx\\.)?doi\\.org/)?(${DOI.source})$`, 'i').exec(value.trim());
    if (inQuery) return { kind: 'doi', doi: cleanDoi(inQuery[1]!) };
  }

  if (host === 'arxiv.org' || host.endsWith('.arxiv.org')) {
    const id = new RegExp(`^/(?:abs|pdf|html|format)/${ARXIV_ID.source}`).exec(path);
    if (id) return { kind: 'doi', doi: arxivDoi(id[1]!) };
  }
  if (host.endsWith('sciencedirect.com') || host.endsWith('elsevier.com')) {
    const pii = /\/pii\/(S[0-9X]{10,})/i.exec(path);
    if (pii) return { kind: 'pii', pii: pii[1]!.toUpperCase() };
  }
  if (host === 'nature.com') {
    const slug = /^\/articles\/([a-z0-9][a-z0-9._-]*)/i.exec(path);
    if (slug) return { kind: 'doi', doi: cleanDoi(`10.1038/${slug[1]}`) };
  }
  if (host === 'ieeexplore.ieee.org') return { kind: 'error', code: LINK_ERROR.BLOCKED_IEEE };
  if (host === 'scopus.com' || host.endsWith('.scopus.com')) return { kind: 'error', code: LINK_ERROR.BLOCKED_SCOPUS };
  return { kind: 'error', code: LINK_ERROR.UNKNOWN };
}

/** Whether a text is a link, a DOI or an arXiv id, as opposed to anything else (a search, say). */
export function isLink(text: string): boolean {
  const target = parseLink(text);
  return target.kind !== 'error' || target.code !== LINK_ERROR.UNKNOWN;
}

/** The separate links in a paste (whitespace separated), without repeats. */
export function splitLinks(text: string): string[] {
  return [...new Set(text.split(/\s+/).filter(Boolean))];
}

type Fetch = typeof fetch;

async function request(fetcher: Fetch, url: string, signal: AbortSignal | undefined): Promise<Response> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, TIMEOUT_MS);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    // No custom headers: the request stays a CORS "simple request" (no preflight).
    return await fetcher(url, { signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new LinkError(LINK_ERROR.NETWORK);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

const doiPath = (doi: string) => doi.split('/').map(encodeURIComponent).join('/');

async function piiToDoi(fetcher: Fetch, pii: string, signal: AbortSignal | undefined): Promise<string> {
  const res = await request(fetcher, `${CROSSREF}/works?filter=alternative-id:${encodeURIComponent(pii)}&rows=1&select=DOI`, signal);
  if (!res.ok) throw new LinkError(LINK_ERROR.SERVICE);
  const body = (await res.json().catch(() => null)) as { message?: { items?: { DOI?: unknown }[] } } | null;
  const doi = body?.message?.items?.[0]?.DOI;
  if (typeof doi !== 'string' || !doi) throw new LinkError(LINK_ERROR.NOT_FOUND);
  return doi;
}

async function doiToBibtex(fetcher: Fetch, doi: string, signal: AbortSignal | undefined): Promise<string> {
  const crossref = `${CROSSREF}/works/${doiPath(doi)}/transform/application/x-bibtex`;
  const datacite = `${DATACITE}/dois/application/x-bibtex/${doiPath(doi)}`;
  const dataciteFirst = DATACITE_PREFIXES.some((prefix) => doi.toLowerCase().startsWith(prefix));
  let failure: LinkErrorCode = LINK_ERROR.NOT_FOUND;
  for (const url of dataciteFirst ? [datacite, crossref] : [crossref, datacite]) {
    const res = await request(fetcher, url, signal);
    if (res.ok) {
      const text = (await res.text()).trim();
      if (text.startsWith('@')) return text;
    } else if (res.status !== 404) {
      failure = LINK_ERROR.SERVICE;
    }
  }
  throw new LinkError(failure);
}

export interface ResolveOptions {
  signal?: AbortSignal;
  /** Injected in tests. */
  fetcher?: Fetch;
}

/** BibTeX for one link, tidied for the library. Throws `LinkError`. */
export async function resolveLink(input: string, { signal, fetcher = fetch }: ResolveOptions = {}): Promise<string> {
  const target = parseLink(input);
  if (target.kind === 'error') throw new LinkError(target.code);
  const doi = target.kind === 'pii' ? await piiToDoi(fetcher, target.pii, signal) : target.doi;
  return tidyBibtex(await doiToBibtex(fetcher, doi, signal), doi);
}

export interface LinkFailure {
  input: string;
  code: LinkErrorCode;
}

export interface LinksResult {
  entries: string[];
  failures: LinkFailure[];
}

/** Resolves each link in turn (one at a time: these are shared public services). */
export async function resolveLinks(text: string, options: ResolveOptions = {}): Promise<LinksResult> {
  const result: LinksResult = { entries: [], failures: [] };
  for (const input of splitLinks(text).slice(0, MAX_LINKS)) {
    try {
      result.entries.push(await resolveLink(input, options));
    } catch (error) {
      if (!(error instanceof LinkError)) throw error;
      result.failures.push({ input, code: error.code });
    }
  }
  return result;
}

// ---- Tidying what the registries return ----

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const STOP_WORDS = new Set(['a', 'an', 'the', 'on', 'of', 'in', 'for', 'and', 'to', 'with', 'from', 'by', 'at', 'is', 'are', 'el', 'la', 'los', 'las', 'un', 'una', 'de', 'del', 'en', 'y']);
/** Fields whose value is an address, where `&`, `%` and `_` are literal. */
const VERBATIM_FIELDS = new Set(['url', 'doi', 'eprint', 'file']);

const ascii = (text: string) => fold(text).replace(/[^a-z0-9]/g, '');

/** `he2016deep`: first author's surname, year, first significant title word. Empty when nothing is usable. */
export function suggestKey(fields: readonly Pick<BibField, 'name' | 'plain'>[]): string {
  const get = (name: string) => fields.find((f) => f.name.toLowerCase() === name)?.plain ?? '';
  const first = (get('author') || get('editor')).split(/\s+and\s+/i)[0] ?? '';
  const surname = first.includes(',') ? first.split(',')[0]! : (first.trim().split(/\s+/).pop() ?? '');
  const year = /\d{4}/.exec(get('year') || get('date'))?.[0] ?? '';
  const word =
    get('title')
      .split(/\s+/)
      .map(ascii)
      .find((w) => w.length > 1 && !STOP_WORDS.has(w)) ?? '';
  const author = ascii(surname);
  return author || word ? `${author}${year}${word}` : '';
}

/** HTML entities and inline tags the registries leave in titles. */
const stripMarkup = (text: string) =>
  text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/<\/?(?:i|b|em|strong|sub|sup|scp|tt|span|mml:[a-z]+)(?:\s[^<>]*)?>/gi, '');

function tidyValue(name: string, value: string): string {
  if (name === 'month') {
    const bare = /^[{"]?\s*([A-Za-z]{3})[a-z]*\.?\s*[}"]?$/.exec(value);
    const month = bare?.[1]!.toLowerCase();
    return month && MONTHS.includes(month) ? month : value;
  }
  if (VERBATIM_FIELDS.has(name)) return value;
  let out = stripMarkup(value).replace(/(?<!\\)([&%])/g, '\\$1');
  if (name === 'pages') out = out.replace(/\s*[‐-―]\s*/g, '--');
  return out;
}

/**
 * One entry as the library stores it (`@type{key,\n  name = value,\n}`), with a readable key, a
 * standard month macro, `--` in page ranges and LaTeX-safe `&`/`%`. Text that is not exactly one
 * well-formed entry is returned untouched: the import preview reports it.
 */
export function tidyBibtex(raw: string, doi?: string): string {
  const { entries, warnings } = parseBibtex(raw);
  const entry = entries[0];
  if (entries.length !== 1 || warnings.length > 0 || !entry) return raw.trim() + '\n';
  const fields = entry.fields.map((f) => ({ name: f.name.toLowerCase(), value: f.value, plain: stripMarkup(f.plain) }));
  if (doi && !fields.some((f) => f.name === 'doi')) fields.push({ name: 'doi', value: `{${doi}}`, plain: doi });
  const key = suggestKey(fields) || ascii(entry.key) || 'reference';
  return [`@${entry.type.toLowerCase()}{${key},`, ...fields.map((f) => `  ${f.name} = ${tidyValue(f.name, f.value)},`), '}'].join('\n') + '\n';
}
