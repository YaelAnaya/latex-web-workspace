import { CheckIcon, CopyIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { SegmentedControl } from '../../components/SegmentedControl';
import { BORDER, OUTPUT, type Border } from '../lib/model';
import { TABLE_ERROR } from '../lib/serialize';
import type { TableDraft } from '../use-table-draft';
import { TablePreview } from './TablePreview';

const BORDERS: readonly Border[] = [BORDER.BOOKTABS, BORDER.ALL, BORDER.NONE];

export function StyleStep({ draft }: { draft: TableDraft }) {
  const { t } = useTranslation();
  const { model, update } = draft;
  const id = useId();
  const [view, setView] = useState<'preview' | 'code'>('preview');
  const [copied, setCopied] = useState<string | null>(null);
  const floating = model.output === OUTPUT.TABLE;

  const copy = () => {
    navigator.clipboard.writeText(draft.code).then(
      () => setCopied(draft.code),
      () => setCopied(null),
    );
  };

  return (
    <div className="grid min-h-0 flex-1 max-sm:content-start max-sm:overflow-y-auto sm:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="flex min-h-0 min-w-0 flex-col bg-surface max-sm:h-48">
        <div className="flex h-11 shrink-0 items-center justify-between px-4">
          <SegmentedControl
            label={t('builders.table.view')}
            value={view}
            options={[
              { value: 'preview', label: t('builders.table.preview') },
              { value: 'code', label: t('builders.table.code') },
            ]}
            onChange={setView}
          />
          {view === 'code' && (
            <IconButton label={copied === draft.code ? t('builders.copied') : t('builders.copy')} onClick={copy}>
              {copied === draft.code ? <CheckIcon /> : <CopyIcon />}
            </IconButton>
          )}
        </div>
        {view === 'preview' ? (
          <div role="region" tabIndex={0} aria-label={t('builders.table.preview')} className="builder-scroll min-h-0 flex-1 px-4 pb-4">
            <TablePreview model={model} />
          </div>
        ) : (
          <pre tabIndex={0} aria-label={t('builders.table.code')} className="builder-scroll min-h-0 flex-1 px-4 pb-4 font-mono text-[12px] leading-5">
            {draft.code}
          </pre>
        )}
      </div>
      <div className="flex min-h-0 flex-col gap-4 border-t p-4 sm:overflow-y-auto sm:border-t-0 sm:border-l">
        <fieldset>
          <legend className="mb-1 text-[13px] font-medium">{t('builders.table.border.label')}</legend>
          <div className="grid grid-cols-3 gap-1.5">
            {BORDERS.map((border) => (
              <label
                key={border}
                className={cn(
                  'relative flex min-w-0 cursor-pointer flex-col items-center gap-1.5 border py-2 text-[12px] has-focus-visible:outline-2 has-focus-visible:outline-ring',
                  model.border === border ? 'border-primary text-foreground' : 'text-muted-foreground hover:bg-muted',
                )}
              >
                <input type="radio" name={`${id}-border`} className="sr-only" checked={model.border === border} onChange={() => update({ ...model, border })} />
                <BorderSketch border={border} />
                <span className="max-w-full truncate px-1">{t(`builders.table.border.${border}`)}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex items-center justify-between gap-3 text-[13px] font-medium">
          {t('builders.table.headerRow')}
          <Switch size="sm" checked={model.headerRow} onCheckedChange={(headerRow) => update({ ...model, headerRow })} />
        </label>
        <label className="flex items-center justify-between gap-3 text-[13px] font-medium">
          {t('builders.table.floating')}
          <Switch size="sm" checked={floating} onCheckedChange={(checked) => update({ ...model, output: checked ? OUTPUT.TABLE : OUTPUT.TABULAR })} />
        </label>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-caption`} className="text-[13px] font-medium">
            {t('builders.table.caption')}
          </label>
          <Input id={`${id}-caption`} value={model.caption} disabled={!floating} onChange={(event) => update({ ...model, caption: event.target.value })} />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-label`} className="text-[13px] font-medium">
            {t('builders.table.label')}
          </label>
          <Input
            id={`${id}-label`}
            value={model.label}
            disabled={!floating}
            placeholder={t('builders.table.labelPlaceholder')}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={draft.errors.includes(TABLE_ERROR.LABEL_INVALID)}
            className="font-mono"
            onChange={(event) => update({ ...model, label: event.target.value })}
          />
        </div>
      </div>
    </div>
  );
}

function BorderSketch({ border }: { border: Border }) {
  return (
    <svg viewBox="0 0 36 24" className="h-6 w-9" fill="none" stroke="currentColor" aria-hidden>
      {border === BORDER.BOOKTABS && (
        <>
          <path d="M2 3h32M2 21h32" strokeWidth="2" />
          <path d="M2 9h32" />
        </>
      )}
      {border === BORDER.ALL && <path d="M2.5 3.5h31v17h-31zM2.5 9.5h31M2.5 15.5h31M13.5 3.5v17M23.5 3.5v17" />}
      {border === BORDER.NONE && <path d="M5 6h6M16 6h6M27 6h5M5 12h6M16 12h6M27 12h5M5 18h6M16 18h6M27 18h5" />}
    </svg>
  );
}
