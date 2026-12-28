import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BuilderContext } from '../lib/builder-session';
import { packageStatus, type BuilderStatus } from '../lib/status';
import {
  BORDER,
  MAX_COLUMNS,
  MAX_ROWS,
  OUTPUT,
  columnHasData,
  createTable,
  removeColumn,
  removeRow,
  resizeLosesData,
  resizeTable,
  rowHasData,
  type TableModel,
} from './lib/model';
import { parseClipboardTable, pasteCells } from './lib/paste';
import { TABLE_ERROR, serializeTable, tableRequirements, validateTable, type TableError } from './lib/serialize';

const ERROR_KEY = {
  [TABLE_ERROR.LABEL_INVALID]: 'builders.labelInvalid',
  [TABLE_ERROR.LABEL_WITHOUT_CAPTION]: 'builders.table.errors.labelWithoutCaption',
  [TABLE_ERROR.CAPTION_NEEDS_TABLE]: 'builders.table.errors.captionNeedsTable',
  [TABLE_ERROR.EMPTY]: 'builders.table.errors.empty',
} as const satisfies Record<TableError, string>;

interface Notice {
  text: string;
  tone: BuilderStatus['tone'];
  /** Restored by "Undo". */
  previous?: TableModel;
}

/** Table being built. Removing text is immediate and undoable from the status line, until the next edit. */
export function useTableDraft(context: BuilderContext) {
  const { t } = useTranslation();
  const [initial] = useState(() => createTable(3, 3, context.preamble.packages.has('booktabs') ? BORDER.BOOKTABS : BORDER.ALL));
  const [model, setModelState] = useState(initial);
  const [notice, setNotice] = useState<Notice | null>(null);

  const update = (next: TableModel, about: Notice | null = null) => {
    setModelState(next);
    setNotice(about);
  };
  const removed = (text: string): Notice => ({ text, tone: 'info', previous: model });
  const clippedNotice: Notice = { tone: 'warning', text: t('builders.table.clipped', { rows: MAX_ROWS, columns: MAX_COLUMNS }) };

  // Caption and label belong to the floating table; they are kept in case the option comes back.
  const effective = model.output === OUTPUT.TABULAR ? { ...model, caption: '', label: '' } : model;
  const errors = validateTable(effective);
  const { previous } = notice ?? {};

  return {
    model,
    update: (next: TableModel) => update(next),
    resize: (rows: number, columns: number) => update(resizeTable(model, rows, columns), resizeLosesData(model, rows, columns) ? removed(t('builders.table.cellsRemoved')) : null),
    deleteRow: (row: number) => update(removeRow(model, row), rowHasData(model, row) ? removed(t('builders.table.rowRemoved', { row: row + 1 })) : null),
    deleteColumn: (column: number) => update(removeColumn(model, column), columnHasData(model, column) ? removed(t('builders.table.columnRemoved', { column: column + 1 })) : null),
    pasteAt: (row: number, column: number, text: string) => {
      const pasted = pasteCells(model, row, column, parseClipboardTable(text));
      update(pasted.model, pasted.clipped ? clippedNotice : null);
    },
    /** The clipboard becomes the whole table; style, caption and label stay. */
    replaceCells: (text: string) => {
      const empty: TableModel = { ...model, rows: [[{ text: '', raw: false }]], columns: ['l'] };
      const pasted = pasteCells(empty, 0, 0, parseClipboardTable(text));
      const lost = model.rows.some((_, row) => rowHasData(model, row));
      update(pasted.model, lost ? removed(t('builders.table.replaced')) : pasted.clipped ? clippedNotice : null);
    },
    code: serializeTable(effective),
    errors,
    dirty: JSON.stringify(model) !== JSON.stringify(initial),
    notice: notice && ({
      tone: notice.tone,
      text: notice.text,
      ...(previous && { action: { label: t('builders.undo'), run: () => update(previous) } }),
    } satisfies BuilderStatus),
    status: errors[0] ? ({ tone: 'error', text: t(ERROR_KEY[errors[0]]) } satisfies BuilderStatus) : packageStatus(t, tableRequirements(model), context.preamble),
  };
}

export type TableDraft = ReturnType<typeof useTableDraft>;
