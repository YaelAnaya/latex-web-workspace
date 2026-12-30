import { tableFeatures, useTable } from '@tanstack/react-table';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { Formula } from '../../equation/components/Formula';
import { ALIGN, BORDER, OUTPUT, rowCount, type TableCell, type TableModel } from '../lib/model';
import { TEXT_ALIGN } from './text-align';

const features = tableFeatures({});

/** The table roughly as LaTeX prints it (the PDF is the reference). */
export function TablePreview({ model }: { model: TableModel }) {
  const { t } = useTranslation();
  const { border, headerRow } = model;
  const last = rowCount(model) - 1;
  const columns = useMemo(() => model.columns.map((_, i) => ({ id: String(i), accessorFn: (cells: readonly TableCell[]) => cells[i] })), [model.columns]);
  const table = useTable({ features, columns, data: model.rows });
  const caption = model.output === OUTPUT.TABLE ? model.caption.trim() : '';
  return (
    <div className="mx-auto w-fit font-serif text-[14px]">
      <p className="mx-auto mb-2 h-5 max-w-80 truncate text-center" title={caption}>
        {caption && t('builders.table.previewCaption', { caption })}
      </p>
      <table className="border-collapse">
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr key={row.id}>
              {row.getAllCells().map(({ id, column }) => {
                const cell = row.original[Number(column.id)]!;
                return (
                  <td
                    key={id}
                    title={cell.text}
                    className={cn(
                      'h-7 max-w-48 min-w-12 truncate border-foreground px-2.5',
                      TEXT_ALIGN[model.columns[Number(column.id)] ?? ALIGN.LEFT],
                      headerRow && row.index === 0 && 'font-bold',
                      border === BORDER.ALL && 'border',
                      border === BORDER.BOOKTABS && [row.index === 0 && 'border-t-2', row.index === 0 && headerRow && last > 0 && 'border-b', row.index === last && 'border-b-2'],
                    )}
                  >
                    <CellText {...cell} />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Raw cells: `$…$` is typeset, any other LaTeX is shown as written. */
function CellText({ text, raw }: TableCell) {
  if (!raw) return text;
  return text.split(/(\$[^$]+\$)/).map((part, index) => (/^\$[^$]+\$$/.test(part) ? <Formula key={index} latex={part.slice(1, -1)} /> : part));
}
