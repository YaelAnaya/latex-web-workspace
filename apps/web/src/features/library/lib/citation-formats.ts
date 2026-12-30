/**
 * RIS and CSL-JSON, what reference managers and databases export besides BibTeX, turned into BibTeX
 * so that they go through the same preview and import. Only what those formats state is written.
 */
import { fold } from './reference';

interface Citation {
  type: string;
  /** The source's type has no BibTeX equivalent: it becomes `misc`. */
  lossy: boolean;
  key?: string;
  /** Already escaped: an institution carries its own braces, so that it is not read as a surname. */
  authors: string[];
  editors: string[];
  fields: Record<string, string | undefined>;
}
export interface Converted {
  bibtex: string;
  /** Entries whose type was lost. */
  lossy: number;
}

const RIS_TYPES: Record<string, string> = { JOUR: 'article', EJOUR: 'article', MGZN: 'article', NEWS: 'article', JFULL: 'article', CONF: 'inproceedings', CPAPER: 'inproceedings', BOOK: 'book', EBOOK: 'book', EDBOOK: 'book', CHAP: 'incollection', ECHAP: 'incollection', THES: 'phdthesis', RPRT: 'techreport', UNPB: 'unpublished', ELEC: 'misc', GEN: 'misc' };
const CSL_TYPES: Record<string, string> = { article: 'misc', 'article-journal': 'article', 'article-magazine': 'article', 'article-newspaper': 'article', 'paper-conference': 'inproceedings', book: 'book', chapter: 'incollection', thesis: 'phdthesis', report: 'techreport', manuscript: 'unpublished', webpage: 'misc', document: 'misc' };
const CONTAINER: Record<string, string> = { article: 'journal', inproceedings: 'booktitle', incollection: 'booktitle' };
const PUBLISHER: Record<string, string> = { phdthesis: 'school', techreport: 'institution' };

export const isRis = (text: string) => /^\s*TY {2}- ?\w+/.test(text);
export const isCslJson = (text: string) => /^\s*[[{]/.test(text) && /"type"\s*:/.test(text);

/** Text as a BibTeX value: its special characters escaped, and no brace that could close the field. */
const escapeTex = (value: string) => value.replace(/[{}\\]/g, '').replace(/([&%$#_])/g, '\\$1').replace(/\s+/g, ' ').trim();
/** Addresses are copied verbatim by `url` and `doi` styles. */
const VERBATIM = new Set(['doi', 'url']);

function citekey({ key, authors, fields }: Citation, taken: Set<string>): string {
  const ascii = (s: string) => fold(s).normalize('NFKD').replace(/[^a-z0-9]/g, '');
  const surname = ascii(authors[0]?.split(',')[0] ?? '');
  const word = (fields.title ?? '').split(/\s+/).map(ascii).find((w) => w.length > 3) ?? '';
  const own = key && /^[^\s,{}()=#%"'\\~]+$/.test(key) && !/^https?:/.test(key) ? key : '';
  const base = own || `${surname}${fields.year ?? ''}${word}` || 'reference';
  let candidate = base;
  for (let n = 2; taken.has(fold(candidate)); n += 1) candidate = `${base}-${n}`;
  taken.add(fold(candidate));
  return candidate;
}

function serialize(citations: Citation[]): Converted {
  const taken = new Set<string>();
  const entries = citations.map((c) => {
    const fields = Object.entries(c.fields).map(([name, value = '']) => [name, VERBATIM.has(name) ? value.replace(/[{}\s]/g, '') : escapeTex(value)]);
    const lines = [['author', c.authors.join(' and ')], ['editor', c.editors.join(' and ')], ...fields].flatMap(([name, value]) => (value ? [`  ${name} = {${value}},`] : []));
    return `@${c.type}{${citekey(c, taken)},\n${lines.join('\n')}\n}`;
  });
  return { bibtex: entries.join('\n\n'), lossy: citations.filter((c) => c.lossy).length };
}

const pages = (from?: string, to?: string) => (from && to && !/[-–]/.test(from) ? `${from}--${to}` : from?.replace(/\s*[-–]+\s*/g, '--'));
const doi = (value?: string) => value?.trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:\s*)/i, '');
const year = (value?: string) => /\d{4}/.exec(value ?? '')?.[0];

export function risToBibtex(text: string): Converted {
  const citations: Citation[] = [];
  let record: Map<string, string[]> | null = null;
  let last: string[] | null = null;
  for (const line of text.split(/\r\n?|\n/)) {
    const [, tag, value = ''] = /^([A-Z][A-Z0-9]) {2}-(?: (.*))?$/.exec(line.trimEnd()) ?? [];
    if (!tag) {
      // A long value goes on in the next line.
      if (last && line.trim()) last[last.length - 1] += ` ${line.trim()}`;
      continue;
    }
    if (tag === 'TY') record = new Map();
    if (tag === 'ER') {
      if (record) citations.push(risCitation(record));
      record = last = null;
      continue;
    }
    if (!record) continue;
    last = record.get(tag) ?? [];
    last.push(value.trim());
    record.set(tag, last);
  }
  return serialize(citations);
}

function risCitation(record: Map<string, string[]>): Citation {
  const first = (...tags: string[]) => tags.map((tag) => record.get(tag)?.find(Boolean)).find(Boolean);
  const all = (...tags: string[]) => tags.flatMap((tag) => record.get(tag) ?? []).filter(Boolean);
  const known = RIS_TYPES[first('TY') ?? ''];
  const type = known ?? 'misc';
  const container = CONTAINER[type];
  const id = first('ID');
  return {
    type,
    lossy: known === undefined,
    // A database's record number says nothing in a citation: only an id with letters is a key.
    ...(id && /\p{L}/u.test(id) && { key: id }),
    authors: all('AU', 'A1').map(escapeTex),
    editors: all('ED').map(escapeTex),
    fields: {
      title: first('TI', 'T1', 'CT'),
      ...(container && { [container]: first('JO', 'T2', 'JF', 'BT', 'JA') }),
      year: year(first('PY', 'Y1', 'DA')),
      volume: first('VL'),
      number: first('IS'),
      pages: pages(first('SP'), first('EP')),
      [PUBLISHER[type] ?? 'publisher']: first('PB'),
      doi: doi(first('DO')),
      url: first('UR'),
    },
  };
}

interface CslName {
  family?: string;
  given?: string;
  literal?: string;
}
type CslItem = Record<string, unknown>;

export function cslToBibtex(text: string): Converted {
  const parsed: unknown = JSON.parse(text);
  const items = (Array.isArray(parsed) ? parsed : [parsed]).filter((x): x is CslItem => typeof x === 'object' && x !== null && 'type' in x);
  return serialize(items.map(cslCitation));
}

function cslCitation(item: CslItem): Citation {
  const text = (name: string) => {
    const value = item[name];
    return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
  };
  const names = (field: string) => (Array.isArray(item[field]) ? (item[field] as CslName[]) : []).map((n) => (n.family ? escapeTex([n.family, n.given].filter(Boolean).join(', ')) : n.literal ? `{${escapeTex(n.literal)}}` : '')).filter(Boolean);
  const known = CSL_TYPES[text('type') ?? ''];
  const type = known ?? 'misc';
  const container = CONTAINER[type];
  const issued = item['issued'] as { 'date-parts'?: (string | number)[][]; raw?: string; literal?: string } | undefined;
  return {
    type,
    lossy: known === undefined,
    key: text('citation-key') ?? text('id'),
    authors: names('author'),
    editors: names('editor'),
    fields: {
      title: text('title'),
      ...(container && { [container]: text('container-title') }),
      year: year(String(issued?.['date-parts']?.[0]?.[0] ?? issued?.raw ?? issued?.literal ?? '')),
      volume: text('volume'),
      number: text('issue') ?? text('number'),
      pages: pages(text('page')),
      [PUBLISHER[type] ?? 'publisher']: text('publisher'),
      doi: doi(text('DOI')),
      url: text('URL'),
    },
  };
}

/** The text as BibTeX, or null when it is neither RIS nor CSL-JSON. */
export function convertCitations(text: string): Converted | null {
  if (isRis(text)) return risToBibtex(text);
  if (!isCslJson(text)) return null;
  try {
    return cslToBibtex(text);
  } catch {
    return null;
  }
}
