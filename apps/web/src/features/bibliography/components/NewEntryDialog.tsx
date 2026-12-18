import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ACTION_FAILURE, type ActionFailure, type ActionResult } from '../use-bibliography-actions';
import {
  ENTRY_ERROR,
  ENTRY_TYPES,
  FIELD_SPECS,
  MAX_KEY_LENGTH,
  emptyDraft,
  hasErrors,
  serializeEntry,
  validateDraft,
  type EntryDraft,
  type EntryError,
  type EntryType,
  type FieldInput,
} from '../lib/new-entry';

interface NewEntryDialogProps {
  /** Indexed `.bib` paths (saved files plus open buffers). */
  files: readonly string[];
  defaultFile: string | null;
  /** Lowercased keys of every indexed entry, saved or live. */
  existingKeys: ReadonlySet<string>;
  /** Appends the text to the file's editor buffer; resolves the outcome. */
  onSubmit: (path: string, entryText: string, key: string) => Promise<ActionResult>;
  onClose: () => void;
}

const ERROR_KEY = {
  [ENTRY_ERROR.KEY_EMPTY]: 'workspace.bibliography.dialog.errors.keyEmpty',
  [ENTRY_ERROR.KEY_INVALID]: 'workspace.bibliography.dialog.errors.keyInvalid',
  [ENTRY_ERROR.KEY_DUPLICATE]: 'workspace.bibliography.dialog.errors.keyDuplicate',
  [ENTRY_ERROR.FIELD_REQUIRED]: 'workspace.bibliography.dialog.errors.fieldRequired',
  [ENTRY_ERROR.FIELD_UNBALANCED]: 'workspace.bibliography.dialog.errors.fieldUnbalanced',
} as const satisfies Record<EntryError, string>;

const TYPE_KEY = {
  article: 'workspace.bibliography.dialog.types.article',
  book: 'workspace.bibliography.dialog.types.book',
} as const satisfies Record<EntryType, string>;

const FIELD_KEY = {
  author: 'workspace.bibliography.dialog.fields.author',
  title: 'workspace.bibliography.dialog.fields.title',
  journal: 'workspace.bibliography.dialog.fields.journal',
  year: 'workspace.bibliography.dialog.fields.year',
  volume: 'workspace.bibliography.dialog.fields.volume',
  number: 'workspace.bibliography.dialog.fields.number',
  pages: 'workspace.bibliography.dialog.fields.pages',
  publisher: 'workspace.bibliography.dialog.fields.publisher',
  address: 'workspace.bibliography.dialog.fields.address',
  edition: 'workspace.bibliography.dialog.fields.edition',
} as const;

const FAILURE_KEY = {
  [ACTION_FAILURE.NO_TEX]: 'workspace.bibliography.status.no-tex',
  [ACTION_FAILURE.READ_ONLY]: 'workspace.bibliography.status.read-only',
  [ACTION_FAILURE.STALE]: 'workspace.bibliography.status.stale',
  [ACTION_FAILURE.OPEN_FAILED]: 'workspace.bibliography.status.open-failed',
  [ACTION_FAILURE.NO_PLACE]: 'workspace.bibliography.status.no-place',
} as const satisfies Record<ActionFailure, string>;

const SELECT_CLASS =
  'h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';

export function NewEntryDialog({ files, defaultFile, existingKeys, onSubmit, onClose }: NewEntryDialogProps) {
  const { t } = useTranslation();
  const [type, setType] = useState<EntryType>('article');
  const [file, setFile] = useState(defaultFile && files.includes(defaultFile) ? defaultFile : (files[0] ?? ''));
  const [key, setKey] = useState('');
  const [fields, setFields] = useState<Readonly<Record<string, FieldInput>>>({});
  const [attempted, setAttempted] = useState(false);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const draft: EntryDraft = { ...emptyDraft(type), key, fields };
  const errors = validateDraft(draft, existingKeys);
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
    if (hasErrors(errors) || file === '') {
      const form = event.currentTarget;
      queueMicrotask(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    setSubmitting(true);
    const result = await onSubmit(file, serializeEntry(draft), key.trim());
    setSubmitting(false);
    if (!result.ok) setFailure(result.reason);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-3 overflow-y-auto sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{t('workspace.bibliography.dialog.title')}</DialogTitle>
          <DialogDescription>{t('workspace.bibliography.dialog.description')}</DialogDescription>
        </DialogHeader>

        {files.length === 0 ? (
          <p role="alert" className="text-sm text-destructive">
            {t('workspace.bibliography.dialog.noFiles')}
          </p>
        ) : (
          <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <Label htmlFor="bib-type">{t('workspace.bibliography.dialog.type')}</Label>
                <select
                  id="bib-type"
                  className={SELECT_CLASS}
                  value={type}
                  onChange={(event) => setType(event.target.value === 'book' ? 'book' : 'article')}
                >
                  {ENTRY_TYPES.map((entryType) => (
                    <option key={entryType} value={entryType}>
                      {t(TYPE_KEY[entryType])}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="bib-file">{t('workspace.bibliography.dialog.file')}</Label>
                <select id="bib-file" className={SELECT_CLASS} value={file} onChange={(event) => setFile(event.target.value)}>
                  {files.map((path) => (
                    <option key={path} value={path}>
                      {path}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <Label htmlFor="bib-key">
                {t('workspace.bibliography.dialog.key')} <span className="font-normal text-muted-foreground">({t('workspace.bibliography.dialog.required')})</span>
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
                  {t('workspace.bibliography.dialog.keyHint')}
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
                    {spec.required && <span className="font-normal text-muted-foreground"> ({t('workspace.bibliography.dialog.required')})</span>}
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
                    <label className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title={t('workspace.bibliography.dialog.rawHint')}>
                      <input
                        type="checkbox"
                        checked={input?.raw ?? false}
                        onChange={(event) => setField(spec.name, { raw: event.target.checked })}
                        aria-label={`${t('workspace.bibliography.dialog.raw')}: ${t(FIELD_KEY[spec.name as keyof typeof FIELD_KEY])}`}
                      />
                      {t('workspace.bibliography.dialog.raw')}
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
                {t('workspace.bibliography.dialog.preview')}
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
                {t(FAILURE_KEY[failure])}
              </p>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={submitting}>
                {t('workspace.bibliography.dialog.add')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
