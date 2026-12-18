import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { renderDocCard } from './doc-card';
import { commandAt, lookupCommand, signatureText } from './index';

const state = (doc: string) => EditorState.create({ doc });
const hitAt = (doc: string, needle: string, delta = 0) => {
  const s = state(doc);
  return commandAt(s, doc.indexOf(needle) + delta);
};

describe('command docs lookup', () => {
  it('finds entries with or without backslash and starred forms; misses unknown and prototype keys', () => {
    expect(lookupCommand('\\section')?.name).toBe('section');
    expect(lookupCommand('section*')?.name).toBe('section');
    expect(lookupCommand('notACommand')).toBeNull();
    expect(lookupCommand('constructor')).toBeNull();
    expect(lookupCommand('toString')).toBeNull();
  });

  it('builds the signature in the UI language', () => {
    const section = lookupCommand('section')!;
    expect(signatureText(section, 'es')).toMatch(/^\\section\[.+\]\{.+\}$/);
  });
});

describe('commandAt', () => {
  const doc = String.raw`\section[Corto]{Arquitectura del \emph{sistema}} % \textbf{comentario}`;

  it('on the command name → argIndex -1', () => {
    const hit = hitAt(doc, '\\section', 3);
    expect(hit).toMatchObject({ argIndex: -1, from: 0, to: '\\section'.length });
    expect(hit?.doc.name).toBe('section');
  });

  it('inside the optional and the required argument', () => {
    const section = lookupCommand('section')!;
    const optional = section.args.findIndex((a) => a.optional);
    const required = section.args.findIndex((a) => !a.optional);
    expect(hitAt(doc, 'Corto', 1)?.argIndex).toBe(optional);
    expect(hitAt(doc, 'Arquitectura', 1)?.argIndex).toBe(required);
  });

  it('prefers the innermost command inside an argument', () => {
    expect(hitAt(doc, 'sistema', 1)?.doc.name).toBe('emph');
    expect(hitAt(doc, '\\emph', 2)?.argIndex).toBe(-1);
  });

  it('ignores comments, plain text and undocumented commands', () => {
    expect(hitAt(doc, 'comentario', 1)).toBeNull();
    expect(hitAt(doc, '\\textbf', 2)).toBeNull();
    expect(hitAt('texto normal', 'normal', 1)).toBeNull();
    expect(hitAt(String.raw`\miMacro{x}`, 'Macro', 1)).toBeNull();
  });

  it('escaped percent is not a comment', () => {
    expect(hitAt(String.raw`50\% \textbf{x}`, 'textbf', 1)?.doc.name).toBe('textbf');
  });
});

describe('doc card', () => {
  it('marks the hovered argument, shows its description, keeps the body collapsed', () => {
    const section = lookupCommand('section')!;
    const required = section.args.findIndex((a) => !a.optional);
    const card = renderDocCard(section, { argIndex: required });
    expect(card.querySelectorAll('.cm-doc-card-active')).toHaveLength(1);
    expect(card.querySelector('.cm-doc-card-line')?.textContent).toContain(section.args[required]!.description.es);
    expect(card.querySelector<HTMLElement>('.cm-doc-card-body')?.hidden).toBe(true);
    card.querySelector<HTMLButtonElement>('.cm-doc-card-more')!.click();
    expect(card.querySelector<HTMLElement>('.cm-doc-card-body')?.hidden).toBe(false);
    expect(card.querySelector('.cm-doc-card-example')?.textContent).toBe(section.example);
  });

  it('renders catalogue text as text, never markup', () => {
    const card = renderDocCard({ ...lookupCommand('textbf')!, example: '<img src=x onerror=alert(1)>' }, { argIndex: -1, expanded: true });
    expect(card.querySelector('img')).toBeNull();
    expect(card.textContent).toContain('<img');
  });
});
