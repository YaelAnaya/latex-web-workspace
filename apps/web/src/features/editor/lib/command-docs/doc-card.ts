import type { EditorView } from '@codemirror/view';
import { DEFAULT_LANGUAGE, i18next } from '@/lib/i18n';
import { isMacPlatform } from '@/lib/platform';
import { localize, signatureText, type CommandDoc } from './index';
import './doc-card.css';

/**
 * "Firma" hover card: the signature with the hovered argument marked, one
 * line about that argument (or the command), and the example/other
 * arguments behind a disclosure (click, or ⌘I a second time). Text nodes
 * only — catalogue strings never reach innerHTML.
 */

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function chevron(doc: Document): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'cm-doc-card-chevron');
  const path = doc.createElementNS(ns, 'path');
  path.setAttribute('d', 'm6 9 6 6 6-6');
  svg.appendChild(path);
  return svg;
}

const argText = (doc: CommandDoc, index: number, lang: string) => {
  const arg = doc.args[index]!;
  const name = localize(arg.name, lang);
  return arg.optional ? `[${name}]` : `{${name}}`;
};

export interface DocCardOptions {
  argIndex: number;
  expanded?: boolean;
  /** Re-measures the tooltip after the card changes height. */
  view?: EditorView;
}

export function renderDocCard(command: CommandDoc, { argIndex, expanded = false, view }: DocCardOptions, ownerDocument: Document = document): HTMLElement {
  const d = ownerDocument;
  const lang = i18next.language || DEFAULT_LANGUAGE;
  const t = (key: string, fallback: string) => (i18next.exists(key) ? i18next.t(key as never) : fallback);
  const root = el(d, 'div', 'cm-doc-card');

  // Signature + package
  const head = el(d, 'div', 'cm-doc-card-head');
  const signature = el(d, 'code', 'cm-doc-card-signature');
  signature.appendChild(el(d, 'span', argIndex === -1 ? 'cm-doc-card-cmd cm-doc-card-active' : 'cm-doc-card-cmd', `\\${command.name}`));
  command.args.forEach((arg, i) => {
    const group = el(d, 'span', [arg.optional ? 'cm-doc-card-opt' : 'cm-doc-card-req', i === argIndex ? 'cm-doc-card-active' : ''].join(' ').trim());
    group.append(arg.optional ? '[' : '{', el(d, 'i', undefined, localize(arg.name, lang)), arg.optional ? ']' : '}');
    signature.appendChild(group);
  });
  head.append(signature, el(d, 'span', 'cm-doc-card-pkg', command.package === 'latex' ? 'LaTeX' : command.package));
  root.appendChild(head);

  // One line: the hovered argument, else the summary.
  const arg = argIndex >= 0 ? command.args[argIndex] : undefined;
  const line = el(d, 'p', 'cm-doc-card-line');
  if (arg) {
    line.append(el(d, 'code', 'cm-doc-card-argname', argText(command, argIndex, lang)), ' ');
    if (arg.optional) line.append(el(d, 'span', 'cm-doc-card-muted', `(${t('editor.commandDocs.optional', 'opcional')}) `));
    line.append(localize(arg.description, lang));
  } else line.textContent = localize(command.summary, lang);
  root.appendChild(line);

  // Details: everything else, collapsed.
  const body = el(d, 'div', 'cm-doc-card-body');
  if (arg) body.appendChild(el(d, 'p', undefined, localize(command.summary, lang)));
  if (command.details) body.appendChild(el(d, 'p', 'cm-doc-card-muted', localize(command.details, lang)));
  const others = command.args.map((_, i) => i).filter((i) => i !== argIndex);
  if (others.length > 0) {
    const list = el(d, 'ul', 'cm-doc-card-args');
    for (const i of others) {
      const item = el(d, 'li');
      item.append(el(d, 'code', undefined, argText(command, i, lang)), ' ', el(d, 'span', 'cm-doc-card-muted', localize(command.args[i]!.description, lang)));
      list.appendChild(item);
    }
    body.appendChild(list);
  }
  if (command.starred) body.appendChild(el(d, 'p', 'cm-doc-card-muted', localize(command.starred, lang)));
  body.appendChild(el(d, 'pre', 'cm-doc-card-example', command.example));
  body.hidden = !expanded;
  root.appendChild(body);

  const more = el(d, 'button', 'cm-doc-card-more');
  more.type = 'button';
  const label = el(d, 'span');
  const sync = (open: boolean) => {
    body.hidden = !open;
    more.setAttribute('aria-expanded', String(open));
    label.textContent = open ? t('editor.commandDocs.less', 'Menos') : t('editor.commandDocs.more', 'Ejemplo y argumentos');
  };
  more.append(label, el(d, 'kbd', undefined, isMacPlatform() ? '⌘I' : 'Ctrl+I'), chevron(d));
  // Instant, not animated: the tooltip is re-anchored after the height change (CodeMirror positions by `top`).
  more.addEventListener('mousedown', (e) => e.preventDefault());
  more.addEventListener('click', () => {
    sync(body.hidden);
    view?.requestMeasure();
  });
  sync(expanded);
  root.appendChild(more);
  return root;
}

/** Completion info pane: signature + summary (the full card is one ⌘I away). */
export function renderDocInfo(command: CommandDoc, ownerDocument: Document = document): HTMLElement {
  const lang = i18next.language || DEFAULT_LANGUAGE;
  const root = el(ownerDocument, 'div', 'cm-doc-info');
  root.append(el(ownerDocument, 'code', undefined, signatureText(command, lang)), el(ownerDocument, 'p', undefined, localize(command.summary, lang)));
  return root;
}
