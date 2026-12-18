import { EditorView, ViewPlugin, type PluginValue, type ViewUpdate } from '@codemirror/view';
import { i18next } from '@/lib/i18n';
import { headingsOf, sectionPathAt, type SectionHeading } from './document-structure';

/**
 * Sticky section header: once a heading scrolls above the viewport, its
 * path (`Arquitectura › Objetivos`) stays pinned at the top of the editor;
 * clicking it jumps back to the heading. Scroll-driven, so it never
 * animates; reads layout in CodeMirror's measure phase.
 */

interface Measured {
  path: SectionHeading[];
  top: number;
  inset: number;
}

class StickySection implements PluginValue {
  private readonly dom: HTMLButtonElement;
  private target: SectionHeading | null = null;
  private key = '';
  private readonly view: EditorView;

  constructor(view: EditorView) {
    this.view = view;
    const doc = view.dom.ownerDocument;
    this.dom = doc.createElement('button');
    this.dom.type = 'button';
    this.dom.className = 'cm-sticky-section';
    this.dom.hidden = true;
    this.dom.addEventListener('mousedown', (e) => e.preventDefault());
    this.dom.addEventListener('click', this.reveal);
    view.dom.appendChild(this.dom);
    view.scrollDOM.addEventListener('scroll', this.schedule, { passive: true });
    this.schedule();
  }

  update(update: ViewUpdate) {
    if (update.docChanged || update.geometryChanged || update.viewportChanged) this.schedule();
  }

  destroy() {
    this.view.scrollDOM.removeEventListener('scroll', this.schedule);
    this.dom.remove();
  }

  private readonly schedule = () => {
    this.view.requestMeasure<Measured>({ key: this, read: this.read, write: this.write });
  };

  private readonly read = (view: EditorView): Measured => {
    const scroller = view.scrollDOM.getBoundingClientRect();
    const block = view.lineBlockAtHeight(scroller.top - view.documentTop);
    // Headings above the first visible line; a heading that is itself at the top is still readable.
    const path = block.from > 0 ? sectionPathAt(headingsOf(view.state.doc), block.from - 1) : [];
    const inset = view.contentDOM.getBoundingClientRect().left - view.dom.getBoundingClientRect().left;
    return { path, top: view.scrollDOM.offsetTop, inset };
  };

  private readonly write = ({ path, top, inset }: Measured) => {
    const last = path[path.length - 1] ?? null;
    this.target = last;
    this.dom.hidden = !last;
    if (!last) return;
    this.dom.style.top = `${top}px`;
    this.dom.style.paddingLeft = `${inset + 6}px`;
    const key = path.map((h) => `${h.from}:${h.title}`).join('|');
    if (key === this.key) return;
    this.key = key;
    const doc = this.dom.ownerDocument;
    const command = doc.createElement('span');
    command.className = 'cm-sticky-section-cmd';
    command.textContent = `\\${last.command}`;
    const trail = doc.createElement('span');
    trail.className = 'cm-sticky-section-path';
    path.forEach((heading, i) => {
      if (i > 0) {
        const sep = doc.createElement('span');
        sep.className = 'cm-sticky-section-sep';
        sep.textContent = '›';
        trail.append(sep);
      }
      const title = doc.createElement('span');
      if (i === path.length - 1) title.className = 'cm-sticky-section-current';
      title.textContent = heading.title || `\\${heading.command}`;
      trail.append(title);
    });
    const line = doc.createElement('span');
    line.className = 'cm-sticky-section-line';
    line.textContent = String(last.line);
    this.dom.replaceChildren(command, trail, line);
    this.dom.setAttribute('aria-label', i18next.t('workspace.editor.stickySection', { title: last.title }));
  };

  private readonly reveal = () => {
    const heading = this.target;
    if (!heading) return;
    this.view.dispatch({ selection: { anchor: heading.from }, effects: EditorView.scrollIntoView(heading.from, { y: 'start' }) });
    this.view.focus();
  };
}

export const stickySection = ViewPlugin.fromClass(StickySection);

export const stickySectionTheme = EditorView.theme({
  '.cm-sticky-section': {
    position: 'absolute',
    insetInline: '0',
    zIndex: '3',
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    height: '26px',
    paddingRight: '12px',
    border: 'none',
    borderBottom: '1px solid var(--border)',
    background: 'var(--background)',
    color: 'var(--foreground)',
    fontFamily: 'var(--font-sans)',
    fontSize: '12px',
    textAlign: 'left',
    cursor: 'pointer',
  },
  '.cm-sticky-section[hidden]': { display: 'none' },
  '.cm-sticky-section:focus-visible': { outline: '2px solid var(--ring)', outlineOffset: '-2px' },
  '.cm-sticky-section-cmd': { fontFamily: 'var(--font-mono)', fontSize: '11.5px', color: 'var(--code-command)', flexShrink: '0' },
  '.cm-sticky-section-path': { display: 'flex', minWidth: '0', gap: '6px', overflow: 'hidden', whiteSpace: 'nowrap', color: 'var(--muted-foreground)' },
  '.cm-sticky-section-path > span': { overflow: 'hidden', textOverflow: 'ellipsis' },
  '.cm-sticky-section-path > .cm-sticky-section-sep': { flexShrink: '0' },
  '.cm-sticky-section-current': { color: 'var(--foreground)' },
  '.cm-sticky-section-line': {
    marginLeft: 'auto',
    flexShrink: '0',
    fontFamily: 'var(--font-mono)',
    fontSize: '10.5px',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--muted-foreground)',
  },
  '@media (hover: hover) and (pointer: fine)': {
    '.cm-sticky-section:hover .cm-sticky-section-current': { textDecoration: 'underline', textUnderlineOffset: '2px' },
  },
});
