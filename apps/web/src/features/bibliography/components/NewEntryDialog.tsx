import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  ENTRY_ERROR,
  ENTRY_TYPES,
  FIELD_SPECS,
  MAX_KEY_LENGTH,
  emptyDraft,
  hasErrors,
  keyId,
  serializeEntry,
  validateDraft,
  type EntryDraft,
  type EntryError,
  type EntryType,
  type FieldInput,
} from '../lib/new-entry';

/** `taken`: the library already has a reference with that key. */
export type NewEntryResult = { ok: true } | { ok: false; taken: boolean; message: string };

interface NewEntryDialogProps {
  /** Lowercased keys the project already has (its `.bib` files and `pliego.bib`), saved or live. */
  existingKeys: ReadonlySet<string>;
  /** Registers the entry in the library and uses it in the project (ADR-0010); resolves the outcome. */
  onSubmit: (entryText: string, key: string) => Promise<NewEntryResult>;
  onClose: () => void;
}

const ERROR_KEY = {
  [ENTRY_ERROR.KEY_EMPTY]: 'editor.bibliography.dialog.errors.keyEmpty',
  [ENTRY_ERROR.KEY_INVALID]: 'editor.bibliography.dialog.errors.keyInvalid',
  [ENTRY_ERROR.KEY_DUPLICATE]: 'editor.bibliography.dialog.errors.keyDuplicate',
  [ENTRY_ERROR.FIELD_REQUIRED]: 'editor.bibliography.dialog.errors.fieldRequired',
  [ENTRY_ERROR.FIELD_UNBALANCED]: 'editor.bibliography.dialog.errors.fieldUnbalanced',
} as const satisfies Record<EntryError, string>;

const TYPE_KEY = {
  article: 'editor.bibliography.dialog.types.article',
  book: 'editor.bibliography.dialog.types.book',
} as const satisfies Record<EntryType, string>;

const FIELD_KEY = {
  author: 'editor.bibliography.dialog.fields.author',
  title: 'editor.bibliography.dialog.fields.title',
  journal: 'editor.bibliography.dialog.fields.journal',
  year: 'editor.bibliography.dialog.fields.year',
  volume: 'editor.bibliography.dialog.fields.volume',
  number: 'editor.bibliography.dialog.fields.number',
  pages: 'editor.bibliography.dialog.fields.pages',
  publisher: 'editor.bibliography.dialog.fields.publisher',
  address: 'editor.bibliography.dialog.fields.address',
  edition: 'editor.bibliography.dialog.fields.edition',
} as const;

const SELECT_CLASS =
  'h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';

/**
 * "New entry": an article or a book written by hand. It is registered in the library and used in
 * the project (ADR-0010); Pliego does not write to the project's own `.bib` files.
 */
export function NewEntryDialog({ existingKeys, onSubmit, onClose }: NewEntryDialogProps) {
  const { t } = useTranslation();
  const [type, setType] = useState<EntryType>('article');
  const [key, setKey] = useState('');
  const [fields, setFields] = useState<Readonly<Record<string, FieldInput>>>({});
  const [attempted, setAttempted] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Keys the library refused: known only after trying, so they are remembered for this dialog.
  const [taken, setTaken] = useState<ReadonlySet<string>>(new Set());

  const draft: EntryDraft = { ...emptyDraft(type), key, fields };
  const errors = validateDraft(draft, taken.size > 0 ? new Set([...existingKeys, ...taken]) : existingKeys);
  const keyError = key !== '' || attempted ? errors.key : null;
  const specs = FIELD_SPECS[type];
  const fieldError = (name: string): EntryError | undefined => {
    const error = errors.fields[name];
    // Required-field errors wait for a submit attempt; unbalanced raw braces are shown while typing.
    return error === ENTRY_ERROR.FIELD_REQUIRED && !attempted ? undefined : error;
  };
  const preview = serializeEntry({ ...draft, key: key.trim() || 'key' });

  const setField = (name: string, patch: Partial<FieldInput>) =>
    setFields((current) => ({ ...current, [name]: { value: '', raw: false, ...current[name], ...patch } }));

  const submit = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setAttempted(true);
    setFailure(null);
    if (hasErrors(errors)) {
      const form = event.currentTarget;
      queueMicrotask(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    setSubmitting(true);
    const result = await onSubmit(serializeEntry(draft), key.trim());
    setSubmitting(false);
    if (result.ok) return;
    if (result.taken) setTaken((current) => new Set([...current, keyId(key.trim())]));
    else setFailure(result.message);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-3 overflow-y-auto sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{t('editor.bibliography.dialog.title')}</DialogTitle>
          <DialogDescription>{t('editor.bibliography.dialog.description')}</DialogDescription>
        </DialogHeader>

        <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="bib-type">{t('editor.bibliography.dialog.type')}</Label>
            <select id="bib-type" className={SELECT_CLASS} value={type} onChange={(event) => setType(event.target.value === 'book' ? 'book' : 'article')}>
              {ENTRY_TYPES.map((entryType) => (
                <option key={entryType} value={entryType}>
                  {t(TYPE_KEY[entryType])}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <Label htmlFor="bib-key">
              {t('editor.bibliography.dialog.key')} <span className="font-normal text-muted-foreground">({t('editor.bibliography.dialog.required')})</span>
            </Label>
            <Input
              id="bib-key"
              value={key}
              maxLength={MAX_KEY_LENGTH + 1}
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              aria-invalid={keyError !== null}
              aria-describedby={keyError ? 'bib-key-error' : 'bib-key-hint'}
              onChange={(event) => setKey(event.target.value)}
            />
            {keyError ? (
              <p id="bib-key-error" role="alert" className="text-xs text-destructive">
                {t(ERROR_KEY[keyError])}
              </p>
            ) : (
              <p id="bib-key-hint" className="text-xs text-muted-foreground">
                {t('editor.bibliography.dialog.keyHint')}
              </p>
            )}
          </div>

          {specs.map((spec) => {
            const input = fields[spec.name];
            const error = fieldError(spec.name);
            const id = `bib-field-${spec.name}`;
            return (
              <div key={`${type}-${spec.name}`} className="flex flex-col gap-1">
                <Label htmlFor={id}>
                  {t(FIELD_KEY[spec.name as keyof typeof FIELD_KEY])}
                  {spec.required && <span className="font-normal text-muted-foreground"> ({t('editor.bibliography.dialog.required')})</span>}
                </Label>
                <div className="flex items-center gap-2">
                  <Input
                    id={id}
                    value={input?.value ?? ''}
                    autoComplete="off"
                    aria-invalid={error !== undefined}
                    aria-describedby={error ? `${id}-error` : undefined}
                    onChange={(event) => setField(spec.name, { value: event.target.value })}
                  />
                  <label className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title={t('editor.bibliography.dialog.rawHint')}>
                    <input
                      type="checkbox"
                      checked={input?.raw ?? false}
                      onChange={(event) => setField(spec.name, { raw: event.target.checked })}
                      aria-label={`${t('editor.bibliography.dialog.raw')}: ${t(FIELD_KEY[spec.name as keyof typeof FIELD_KEY])}`}
                    />
                    {t('editor.bibliography.dialog.raw')}
                  </label>
                </div>
                {error && (
                  <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
                    {t(ERROR_KEY[error])}
                  </p>
                )}
              </div>
            );
          })}

          <div className="flex flex-col gap-1">
            <span id="bib-preview-label" className="text-sm font-medium">
              {t('editor.bibliography.dialog.preview')}
            </span>
            <pre
              tabIndex={0}
              aria-labelledby="bib-preview-label"
              className="max-h-40 overflow-auto rounded-lg border bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap"
            >
              {preview}
            </pre>
          </div>

          {failure && (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={submitting}>
              {t('editor.bibliography.dialog.add')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
