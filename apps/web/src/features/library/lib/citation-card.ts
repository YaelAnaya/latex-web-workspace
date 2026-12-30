/**
 * Card of a cited reference in the editor (R6-01): the article, its PDF, what was noted on it and
 * the evidence recorded from it. Text nodes only: nothing of a reference is read as HTML.
 */
import { authorList } from './reference';
import { formatAuthors, plainText } from '@/features/bibliography/lib/format';
import type { Annotation, Reference, ResearchFinding } from '@/lib/api-contract';
import './citation-card.css';

export interface CitationCardLabels {
  openPdf: string;
  notes: string;
  evidence: string;
  page: (page: number) => string;
  /** What it is and whether somebody checked it. */
  state: (finding: ResearchFinding) => string;
  more: (count: number) => string;
}
export interface CitationCardData {
  reference: Reference;
  annotations: readonly Annotation[];
  findings: readonly ResearchFinding[];
}

const SHOWN = 3;

export function renderCitationCard({ reference: ref, annotations, findings }: CitationCardData, labels: CitationCardLabels, language: string, doc: Document = document): HTMLElement {
  const el = (tag: string, className: string, text?: string) => {
    const node = doc.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const card = el('div', 'cm-citation-card');
  card.append(el('div', 'cm-citation-title', ref.title ? plainText(ref.title) : ref.citekey));
  const author = ref.author ? plainText(ref.author) : null;
  // A long list of authors would push everything else out of the card.
  const authors = author ? (author.split(/\s+and\s+/i).length > 4 ? formatAuthors(author) : authorList(author, language)) : null;
  const facts = [authors, ref.year && plainText(ref.year)].filter(Boolean).join(' · ');
  if (facts) card.append(el('div', 'cm-citation-muted', facts));

  const section = (title: string, items: { text: string; meta: string }[]) => {
    if (items.length === 0) return;
    card.append(el('div', 'cm-citation-heading', title));
    const list = el('ul', 'cm-citation-list');
    for (const item of items.slice(0, SHOWN)) {
      const li = el('li', '', item.text);
      li.append(' ', el('span', 'cm-citation-muted', item.meta));
      list.append(li);
    }
    card.append(list);
    if (items.length > SHOWN) card.append(el('div', 'cm-citation-muted', labels.more(items.length - SHOWN)));
  };
  section(
    labels.evidence,
    findings.filter((f) => f.referenceId === ref.id && f.kind !== 'review' && f.status !== 'rejected').map((f) => ({ text: f.statement, meta: [f.locator, labels.state(f)].filter(Boolean).join(' · ') })),
  );
  section(
    labels.notes,
    annotations.flatMap((a) => (a.comment || a.quote ? [{ text: a.comment || a.quote, meta: labels.page(a.page) }] : [])),
  );
  if (ref.file || annotations.length > 0) {
    const link = el('a', 'cm-citation-link', labels.openPdf) as HTMLAnchorElement;
    link.href = `/library/${encodeURIComponent(ref.id)}/read`;
    link.target = '_blank';
    link.rel = 'noreferrer';
    card.append(link);
  }
  return card;
}
