import { CheckIcon, CodeIcon, CopyIcon, MinusIcon, PlusIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Toggle } from '@/components/ui/toggle';
import { DiscardChangesDialog } from '../../components/DiscardChangesDialog';
import { PackageWarning } from '../../components/PackageWarning';
import { StaleAlert } from '../../components/StaleAlert';
import { missingPackages } from '../../lib/preamble';
import type { BuildersController, BuilderRequest } from '../../use-builders';
import {
  BORDER,
  MAX_COLUMNS,
  MAX_ROWS,
  OUTPUT,
  columnCount,
  columnHasData,
  createTable,
  insertColumn,
  insertRow,
  removeColumn,
  removeRow,
  resizeLosesData,
  resizeTable,
  rowCount,
  rowHasData,
  setAlign,
  setCell,
  type Border,
  type Output,
  type TableModel,
} from '../lib/model';
import { TABLE_ERROR, serializeTable, tableRequirements, validateTable, type TableError } from '../lib/serialize';
import { TableGrid, type CellPosition } from './TableGrid';

interface TableDialogProps {
  request: BuilderRequest;
  controller: BuildersController;
}

const BORDERS: readonly Border[] = [BORDER.NONE, BORDER.ALL, BORDER.BOOKTABS];
const OUTPUTS: readonly Output[] = [OUTPUT.TABLE, OUTPUT.TABULAR];

const ERROR_KEY = {
  [TABLE_ERROR.LABEL_INVALID]: 'builders.labelInvalid',
  [TABLE_ERROR.LABEL_WITHOUT_CAPTION]: 'builders.table.errors.labelWithoutCaption',
  [TABLE_ERROR.CAPTION_NEEDS_TABLE]: 'builders.table.errors.captionNeedsTable',
  [TABLE_ERROR.EMPTY]: 'builders.table.errors.empty',
} as const satisfies Record<TableError, string>;

export function TableDialog({ request, controller }: TableDialogProps) {
  const { t } = useTranslation();
  const { context } = request;
  const [initial] = useState<TableModel>(() => createTable(3, 3, context.preamble.packages.has('booktabs') ? BORDER.BOOKTABS : BORDER.ALL));
  const [model, setModel] = useState(initial);
  const [active, setActive] = useState<CellPosition>({ row: 0, column: 0 });
  const [pending, setPending] = useState<{ next: TableModel; reason: 'rows' | 'columns' } | null>(null);
  const [stale, setStale] = useState(false);
  const [revalidateFailed, setRevalidateFailed] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const rows = rowCount(model);
  const columns = columnCount(model);
  const activeCell = model.rows[active.row]?.[active.column];
  const output = serializeTable(model);
  const errors = validateTable(model);
  const missing = missingPackages(tableRequirements(model), context.preamble);
  const needed = tableRequirements(model).map((item) => item.package);
  const changed = JSON.stringify(model) !== JSON.stringify(initial);
  const floating = model.output === OUTPUT.TABLE;

  /** Applies a structural change, asking first when it would discard typed data. */
  const apply = (next: TableModel, losesData: boolean, reason: 'rows' | 'columns') => {
    if (losesData) setPending({ next, reason });
    else setModel(next);
  };
  const clampActive = (next: TableModel) =>
    setActive((current) => ({ row: Math.min(current.row, rowCount(next) - 1), column: Math.min(current.column, columnCount(next) - 1) }));

  const resize = (nextRows: number, nextColumns: number) => {
    const next = resizeTable(model, nextRows, nextColumns);
    apply(next, resizeLosesData(model, rowCount(next), columnCount(next)), nextRows < rows ? 'rows' : 'columns');
    clampActive(next);
  };

  const requestClose = () => (changed ? setConfirmDiscard(true) : controller.cancel());

  const confirm = () => {
    const outcome = controller.insert(output, { block: true });
    if (!outcome.ok) {
      setStale(true);
      setRevalidateFailed(false);
    }
  };

  const revalidate = () => {
    if (controller.revalidate()) {
      setStale(false);
      setRevalidateFailed(false);
    } else setRevalidateFailed(true);
  };

  const copy = () => {
    navigator.clipboard.writeText(output).then(
      () => setCopied(output),
      () => setCopied(null),
    );
  };

  const numberField = (id: string, label: string, value: number, max: number, onChange: (value: number) => void) => (
    <div className="flex items-center gap-1.5">
      <label htmlFor={id} className="text-[13px]">
        {label}
      </label>
      <Input
        id={id}
        type="number"
        min={1}
        max={max}
        value={value}
        onChange={(event) => {
          const parsed = event.target.valueAsNumber;
          if (Number.isFinite(parsed)) onChange(Math.min(max, Math.max(1, Math.trunc(parsed))));
        }}
        className="h-7 w-16 px-1.5 text-center"
      />
    </div>
  );

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && requestClose()}>
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] gap-3 overflow-y-auto sm:max-w-[840px]"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            controller.restoreFocus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('builders.table.title')}</DialogTitle>
            <DialogDescription>{t('builders.fileContext', { name: context.fileName })}</DialogDescription>
          </DialogHeader>

          <div role="toolbar" aria-label={t('builders.table.toolbar')} className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {numberField('table-rows', t('builders.table.rows'), rows, MAX_ROWS, (value) => resize(value, columns))}
            {numberField('table-columns', t('builders.table.columns'), columns, MAX_COLUMNS, (value) => resize(rows, value))}
            <div className="flex items-center gap-1">
              <Button type="button" variant="outline" size="xs" onClick={() => setModel(insertRow(model, active.row + 1))} disabled={rows >= MAX_ROWS}>
                <PlusIcon data-icon="inline-start" />
                {t('builders.table.addRow')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={rows <= 1}
                onClick={() => {
                  const next = removeRow(model, active.row);
                  apply(next, rowHasData(model, active.row), 'rows');
                  clampActive(next);
                }}
              >
                <MinusIcon data-icon="inline-start" />
                {t('builders.table.removeRow')}
              </Button>
              <Button type="button" variant="outline" size="xs" onClick={() => setModel(insertColumn(model, active.column + 1))} disabled={columns >= MAX_COLUMNS}>
                <PlusIcon data-icon="inline-start" />
                {t('builders.table.addColumn')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={columns <= 1}
                onClick={() => {
                  const next = removeColumn(model, active.column);
                  apply(next, columnHasData(model, active.column), 'columns');
                  clampActive(next);
                }}
              >
                <MinusIcon data-icon="inline-start" />
                {t('builders.table.removeColumn')}
              </Button>
            </div>
            <label className="flex items-center gap-1.5 text-[13px]">
              <Switch size="sm" checked={model.headerRow} onCheckedChange={(checked) => setModel({ ...model, headerRow: checked })} />
              {t('builders.table.headerRow')}
            </label>
            <Toggle
              size="sm"
              variant="outline"
              pressed={activeCell?.raw ?? false}
              onPressedChange={(pressed) => setModel(setCell(model, active.row, active.column, { raw: pressed }))}
              aria-label={t('builders.table.rawToggle', { row: active.row + 1, column: active.column + 1 })}
            >
              <CodeIcon />
              {t('builders.table.raw')}
            </Toggle>
          </div>

          <TableGrid
            model={model}
            active={active}
            onActiveChange={setActive}
            onCellChange={({ row, column }, text) => setModel((current) => setCell(current, row, column, { text }))}
            onAlignChange={(column, align) => setModel(setAlign(model, column, align))}
          />
          <p className="text-[12px] text-muted-foreground">{t('builders.table.gridHint')}</p>

          <div className="grid gap-3 sm:grid-cols-2">
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1 text-[13px] font-medium">{t('builders.table.border.label')}</legend>
              {BORDERS.map((value) => (
                <label key={value} className="flex items-center gap-1.5 text-[13px]">
                  <input
                    type="radio"
                    name="table-border"
                    checked={model.border === value}
                    onChange={() => setModel({ ...model, border: value })}
                    className="size-4 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  />
                  {t(`builders.table.border.${value}`)}
                </label>
              ))}
            </fieldset>
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1 text-[13px] font-medium">{t('builders.table.output.label')}</legend>
              {OUTPUTS.map((value) => (
                <label key={value} className="flex items-center gap-1.5 text-[13px]">
                  <input
                    type="radio"
                    name="table-output"
                    checked={model.output === value}
                    onChange={() => setModel({ ...model, output: value })}
                    className="size-4 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  />
                  {t(`builders.table.output.${value}`)}
                </label>
              ))}
            </fieldset>
            <div className="flex flex-col gap-1">
              <label htmlFor="table-caption" className="text-[13px] font-medium">
                {t('builders.table.caption')}
              </label>
              <Input id="table-caption" value={model.caption} disabled={!floating} onChange={(event) => setModel({ ...model, caption: event.target.value })} />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="table-label" className="text-[13px] font-medium">
                {t('builders.table.label')}
              </label>
              <Input
                id="table-label"
                value={model.label}
                disabled={!floating}
                spellCheck={false}
                autoComplete="off"
                placeholder="tab:resultados"
                className="font-mono"
                aria-invalid={errors.includes(TABLE_ERROR.LABEL_INVALID)}
                onChange={(event) => setModel({ ...model, label: event.target.value })}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <div className="text-[13px] font-medium">{t('builders.table.code')}</div>
              <Button type="button" variant="ghost" size="xs" onClick={copy}>
                {copied === output ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
                {copied === output ? t('builders.copied') : t('builders.copy')}
              </Button>
            </div>
            <pre
              tabIndex={0}
              aria-label={t('builders.table.code')}
              className="max-h-36 overflow-auto rounded-md border border-border bg-muted/30 px-2 py-1.5 font-mono text-[12px] outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {output}
            </pre>
            <p className="text-[12px] text-muted-foreground">{t('builders.table.previewNote')}</p>
          </div>

          <div className="flex flex-col gap-2" aria-live="polite">
            {errors.length > 0 && (
              <ul className="list-disc pl-5 text-[13px] text-destructive">
                {errors.map((error) => (
                  <li key={error}>{t(ERROR_KEY[error])}</li>
                ))}
              </ul>
            )}
            <PackageWarning missing={missing} preamble={context.preamble} needed={needed} />
            {stale && <StaleAlert noTarget={revalidateFailed} onRevalidate={revalidate} />}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={requestClose}>
              {t('common.cancel')}
            </Button>
            <Button type="button" disabled={errors.length > 0} onClick={confirm}>
              {t('builders.insert')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('builders.table.deleteDataTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{pending?.reason === 'columns' ? t('builders.table.deleteColumnsData') : t('builders.table.deleteRowsData')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (pending) setModel(pending.next);
                setPending(null);
              }}
            >
              {t('builders.table.deleteConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <DiscardChangesDialog open={confirmDiscard} onOpenChange={setConfirmDiscard} onDiscard={controller.cancel} />
    </>
  );
}
