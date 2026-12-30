import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, CopyIcon, PencilIcon, WrapTextIcon } from 'lucide-react';
import { Fragment, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { RowContextMenu } from '@/components/app/menu/ActionMenu';
import type { MenuEntry } from '@/components/app/menu/menu-entries';
import { Button } from '@/components/ui/button';
import { bibtexLanguage } from '@/features/editor/lib/bibtex-language';
import { editorHighlighting, editorTheme } from '@/features/editor/lib/editor-theme';
import { cn } from '@/lib/utils';
import { applyFields, formFields, type FormField } from '../lib/bibtex-fields';
import { entryFolds, hangOf, highlightBibtex, lineValue, type Token } from '../lib/bibtex-highlight';
import { errorCode, LIBRARY_ERRORS, useLibraryErrorMessage } from '../use-library-error';
import './bibtex-viewer.css';

/** Saving belongs to the caller; `done` closes the editor, and an error keeps the draft open. */
export interface BibtexSave {
  run: (bibtex: string, done: () => void) => void;
  pending: boolean;
  error: unknown;
  /** Forgets the error, when the text changes or the edit is cancelled. */
  reset: () => void;
  hint?: string;
}

/** One BibTeX entry by numbered lines: wrap, copy (all, a line or a value), fold and, with `save`, edit. */
export function BibtexViewer({ text: source, save }: { text: string; save?: BibtexSave }) {
  const { t } = useTranslation();
  const text = source.replace(/\n+$/, '');
  const lines = useMemo(() => text.split('\n'), [text]);
  const tokens = useMemo(() => highlightBibtex(text), [text]);
  const folds = useMemo(() => entryFolds(lines), [lines]);
  const [wrap, setWrap] = useState(true);
  const [editing, setEditing] = useState(false);
  const [closed, setClosed] = useState<ReadonlySet<number>>(new Set());
  const { copied, copy } = useCopy();
  const hidden = new Set<number>();
  for (const from of closed) for (let i = from + 1; i <= (folds.get(from) ?? 0); i++) hidden.add(i);

  return (
    <figure className="border border-border bg-background">
      <figcaption className="flex h-9 items-center border-b border-border bg-surface pr-1 pl-3 text-[12px]">
        <h3 className="flex-1 font-medium">BibTeX</h3>
        {!editing && (
          <>
            <IconButton label={t('views.library.bibtex.wrap')} aria-pressed={wrap} onClick={() => setWrap(!wrap)} className="aria-pressed:text-foreground">
              <WrapTextIcon strokeWidth={1.5} />
            </IconButton>
            <IconButton label={t(copied ? 'views.library.bibtex.copied' : 'views.library.bibtex.copyAll')} onClick={() => copy(text)}>
              {copied ? <CheckIcon strokeWidth={1.5} className="text-success" /> : <CopyIcon strokeWidth={1.5} />}
            </IconButton>
            {save && (
              <IconButton label={t('views.library.bibtex.edit')} onClick={() => setEditing(true)}>
                <PencilIcon strokeWidth={1.5} />
              </IconButton>
            )}
          </>
        )}
      </figcaption>
      {editing && save ? (
        <BibtexEditor text={source} save={save} onClose={() => setEditing(false)} />
      ) : (
        <div tabIndex={0} role="region" aria-label="BibTeX" className={cn('bib-code overflow-x-auto py-2 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring', !wrap && 'bib-nowrap')}>
          <div className={cn(!wrap && 'w-max min-w-full')}>
            {lines.map((line, i) => {
              if (hidden.has(i)) return null;
              const end = folds.get(i);
              const shut = closed.has(i);
              const toggle = () => {
                const next = new Set(closed);
                if (!next.delete(i)) next.add(i);
                setClosed(next);
              };
              const value = lineValue(line);
              const menu = (): MenuEntry[] => [
                ...(value ? [{ type: 'item' as const, id: 'value', label: t('views.library.bibtex.copyValue'), icon: CopyIcon, onSelect: () => copy(value) }] : []),
                { type: 'item', id: 'line', label: t('views.library.bibtex.copyLine'), onSelect: () => copy(line.trim()) },
                { type: 'item', id: 'all', label: t('views.library.bibtex.copyAll'), onSelect: () => copy(text) },
                { type: 'separator', id: 'separator' },
                { type: 'item', id: 'wrap', label: t('views.library.bibtex.wrap'), checked: wrap, onSelect: () => setWrap(!wrap) },
              ];
              return (
                <RowContextMenu key={i} entries={menu}>
                  <div className={cn('group/line grid pr-3 hover:bg-[var(--editor-active-line)] data-[state=open]:bg-[var(--editor-active-line)]', wrap ? 'grid-cols-[36px_16px_minmax(0,1fr)]' : 'grid-cols-[36px_16px_max-content]')}>
                    <span aria-hidden className="pr-1 text-right text-muted-foreground/70 tabular-nums select-none">
                      {i + 1}
                    </span>
                    {end === undefined ? (
                      <span />
                    ) : (
                      <button
                        type="button"
                        aria-expanded={!shut}
                        aria-label={t(shut ? 'views.library.bibtex.unfold' : 'views.library.bibtex.fold')}
                        onClick={toggle}
                        className={cn('grid h-5 place-items-center text-muted-foreground hover:text-foreground', !shut && 'opacity-0 group-hover/line:opacity-100 focus-visible:opacity-100')}
                      >
                        {shut ? <ChevronRightIcon aria-hidden className="size-3" /> : <ChevronDownIcon aria-hidden className="size-3" />}
                      </button>
                    )}
                    <Line tokens={shut ? [...tokens[i]!, { text: ' … }', className: 'bib-comment' }] : tokens[i]!} hang={hangOf(line)} />
                  </div>
                </RowContextMenu>
              );
            })}
          </div>
        </div>
      )}
    </figure>
  );
}

function Line({ tokens, hang }: { tokens: readonly Token[]; hang: number }) {
  return (
    <span className="bib-line block" style={{ '--hang': hang } as CSSProperties}>
      {tokens.length === 0
        ? '\u200b'
        : tokens.map((token, i) => (
            <span key={i} className={token.className || undefined}>
              {token.text}
            </span>
          ))}
    </span>
  );
}

type EditMode = 'fields' | 'source';

/** The entry as a form or as BibTeX: two views of one draft, saved together. */
function BibtexEditor({ text, save, onClose }: { text: string; save: BibtexSave; onClose: () => void }) {
  const { t } = useTranslation();
  const errorMessage = useLibraryErrorMessage();
  /** The text the edit started from: a refresh of the list in the meantime does not touch the draft. */
  const [initial] = useState(text);
  const [draft, setDraft] = useState(text);
  const [mode, setMode] = useState<EditMode>(() => (formFields(text) ? 'fields' : 'source'));
  /** A field with unpaired braces: the draft keeps its last valid text. */
  const [broken, setBroken] = useState(false);
  const canUseForm = useMemo(() => formFields(draft) !== null, [draft]);
  const canSave = draft !== initial && draft.trim() !== '' && !broken && !save.pending;
  const submit = () => {
    if (canSave) save.run(draft, onClose);
  };
  const change = (next: string | null) => {
    save.reset();
    setBroken(next === null);
    if (next !== null) setDraft(next);
  };

  const { error } = save;
  const detail = error && typeof error === 'object' && errorCode(error) === LIBRARY_ERRORS.BIBTEX_INVALID && 'detail' in error ? String(error.detail) : null;
  return (
    <>
      <div role="radiogroup" aria-label={t('views.library.bibtex.editAs')} className="flex gap-1 border-b border-border px-2 py-1.5">
        {(['fields', 'source'] as const).map((value) => (
          <label key={value} className="relative cursor-pointer px-2 py-0.5 text-[12px] text-muted-foreground hover:text-foreground has-checked:bg-muted has-checked:font-medium has-checked:text-foreground has-disabled:cursor-default has-disabled:opacity-50 has-focus-visible:outline-2 has-focus-visible:outline-ring">
            <input type="radio" name="bibtex-edit-as" value={value} checked={mode === value} disabled={broken || (value === 'fields' && !canUseForm)} onChange={() => setMode(value)} className="absolute inset-0 cursor-pointer opacity-0" />
            {t(value === 'fields' ? 'views.library.bibtex.fields' : 'views.library.bibtex.source')}
          </label>
        ))}
      </div>
      {mode === 'fields' ? <FieldsForm text={draft} onChange={change} onSubmit={submit} /> : <SourceEditor text={draft} onChange={change} onSubmit={submit} />}
      {error != null || broken ? (
        <p role="alert" className="border-t border-border px-3 py-2 text-[12px] text-pretty text-error">
          {broken ? t('views.library.bibtex.unbalanced') : errorMessage(error)}
          {detail && <span className="mt-0.5 block font-mono text-[11px] text-muted-foreground">{detail}</span>}
        </p>
      ) : (
        save.hint && <p className="border-t border-border px-3 py-2 text-[12px] text-pretty text-muted-foreground">{save.hint}</p>
      )}
      <div className="flex h-11 items-center justify-end gap-2 border-t border-border px-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            save.reset();
            onClose();
          }}
        >
          {t('common.cancel')}
        </Button>
        <Button size="sm" disabled={!canSave} onClick={submit}>
          {t(save.pending ? 'views.library.bibtex.saving' : 'views.library.bibtex.save')}
        </Button>
      </div>
    </>
  );
}

interface DraftView {
  text: string;
  /** The new text, or null while it cannot be written. */
  onChange: (text: string | null) => void;
  onSubmit: () => void;
}

/** One input per field. Values are LaTeX; the ones with macros are only edited as BibTeX. */
function FieldsForm({ text, onChange, onSubmit }: DraftView) {
  const { t } = useTranslation();
  const id = useId();
  const [base] = useState(text);
  const fields = useMemo(() => formFields(base) ?? [], [base]);
  const [changes, setChanges] = useState<Record<string, string>>({});
  const first = useRef<HTMLTextAreaElement>(null);
  useEffect(() => first.current?.focus(), []);
  const set = (field: FormField, value: string) => {
    // Typed back to what it was: the text keeps its own delimiters.
    const next = Object.fromEntries(Object.entries({ ...changes, [field.name]: value }).filter(([name, v]) => name !== field.name || v !== field.value));
    setChanges(next);
    onChange(applyFields(base, next));
  };
  return (
    <form
      className="grid grid-cols-[92px_minmax(0,1fr)] items-start gap-x-3 gap-y-1 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {fields.map((field, i) => (
        <Fragment key={field.name}>
          <label htmlFor={`${id}-${field.name}`} className="pt-1.5 font-mono text-[12px] leading-4 break-words text-muted-foreground">
            {field.name}
          </label>
          <textarea
            ref={i === 0 ? first : undefined}
            id={`${id}-${field.name}`}
            rows={1}
            value={changes[field.name] ?? field.value}
            readOnly={field.locked}
            title={field.locked ? t('views.library.bibtex.locked') : undefined}
            spellCheck={false}
            onChange={(e) => set(field, e.target.value.replace(/\n/g, ' '))}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              e.preventDefault();
              onSubmit();
            }}
            className="field-sizing-content min-h-7 w-full resize-none border border-input bg-background px-2 py-1 text-[13px] leading-[18px] outline-none read-only:border-transparent read-only:text-muted-foreground focus-visible:border-ring"
          />
        </Fragment>
      ))}
    </form>
  );
}

/** The editor's own CodeMirror, with its colours and history. ⌘S saves. */
function SourceEditor({ text, onChange, onSubmit }: DraftView) {
  const host = useRef<HTMLDivElement>(null);
  const [initial] = useState(text);
  const latest = useRef({ onChange, onSubmit });
  useEffect(() => {
    latest.current = { onChange, onSubmit };
  });
  useEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: initial,
        extensions: [
          history(),
          keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => (latest.current.onSubmit(), true) }, ...defaultKeymap, ...historyKeymap]),
          bibtexLanguage,
          editorHighlighting,
          editorTheme,
          EditorView.lineWrapping,
          lineNumbers(),
          EditorView.contentAttributes.of({ 'aria-label': 'BibTeX', spellcheck: 'false' }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) latest.current.onChange(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.focus();
    return () => view.destroy();
  }, [initial]);
  return <div ref={host} className="bib-code py-2" />;
}

function useCopy() {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = (text: string) =>
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1400);
    });
  return { copied, copy };
}
