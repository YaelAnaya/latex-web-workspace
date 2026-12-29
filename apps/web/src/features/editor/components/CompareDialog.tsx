import { tableFeatures, useTable, type ColumnDef } from '@tanstack/react-table';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { DIFF_OPS, diffLines, withContext, type DiffLine } from '../lib/line-diff';

export interface CompareAction {
  label: string;
  onSelect: () => void;
  variant?: 'default' | 'outline' | 'destructive' | 'secondary';
  disabled?: boolean;
}

export interface CompareDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  /** Left = "before" (disk), right = "after" (buffer/draft). Null left = file deleted. */
  leftLabel: string;
  rightLabel: string;
  left: string | null;
  right: string;
  actions: readonly CompareAction[];
}

type Line = DiffLine | { op: 'skip'; count: number };
const features = tableFeatures({});
const COLUMNS: ColumnDef<typeof features, Line>[] = ['oldLine', 'newLine', 'op', 'text'].map((id) => ({ id, accessorFn: (line) => (id in line ? line[id as keyof Line] : null) }));
const CELL: Record<string, string> = {
  oldLine: 'w-10 px-1 text-right text-muted-foreground tabular-nums select-none',
  newLine: 'w-10 px-1 text-right text-muted-foreground tabular-nums select-none',
  op: 'w-4 text-center select-none',
  text: 'pr-2 break-all whitespace-pre-wrap',
};
const SIGN = { [DIFF_OPS.ADD]: '+', [DIFF_OPS.DELETE]: '−', [DIFF_OPS.EQUAL]: ' ' };

/**
 * Read-only unified line diff (text only, keyboard reachable). Actions are
 * explicit buttons; closing keeps everything as it was.
 */
export function CompareDialog({ open, onOpenChange, title, description, leftLabel, rightLabel, left, right, actions }: CompareDialogProps) {
  const { t } = useTranslation();
  const lines = useMemo<Line[]>(() => (open ? withContext(diffLines(left ?? '', right), 3) : []), [open, left, right]);
  const table = useTable({ features, columns: COLUMNS, data: lines });
  const changes = lines.filter((l) => l.op === DIFF_OPS.ADD || l.op === DIFF_OPS.DELETE).length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-3 sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-3 text-[12px] text-muted-foreground">
          <span className="flex items-center gap-1">
            <span aria-hidden className="font-mono text-destructive">−</span>
            {leftLabel}
            {left === null && ` (${t('docs.compare.deleted')})`}
          </span>
          <span className="flex items-center gap-1">
            <span aria-hidden className="font-mono text-success">+</span>
            {rightLabel}
          </span>
          <span className="ml-auto tabular-nums">{t('docs.compare.changes', { count: changes })}</span>
        </div>
        <div
          role="region"
          aria-label={t('docs.compare.diffLabel')}
          tabIndex={0}
          className="min-h-40 flex-1 overflow-auto rounded-md border border-border bg-surface font-mono text-[12px] leading-5 outline-none focus-visible:outline-2 focus-visible:outline-ring"
        >
          {changes === 0 ? (
            <p className="p-3 font-sans text-[13px] text-muted-foreground">{t('docs.compare.identical')}</p>
          ) : (
            <table className="w-full border-collapse">
              <tbody>
                {table.getRowModel().rows.map((row) => {
                  const line = row.original;
                  if (line.op === 'skip') {
                    return (
                      <tr key={row.id} className="text-muted-foreground">
                        <td colSpan={COLUMNS.length} className="bg-muted px-2 py-0.5 font-sans text-[11px]">
                          {t('docs.compare.skipped', { count: line.count })}
                        </td>
                      </tr>
                    );
                  }
                  return (
                    <tr key={row.id} className={cn(line.op === DIFF_OPS.ADD && 'bg-success/10', line.op === DIFF_OPS.DELETE && 'bg-destructive/10')}>
                      {row.getAllCells().map(({ id, column }) => (
                        <td key={id} className={CELL[column.id]} aria-label={column.id === 'op' ? t(`docs.compare.op.${line.op}`) : undefined}>
                          {column.id === 'op' ? SIGN[line.op] : column.id === 'text' ? line.text || ' ' : column.id === 'oldLine' ? line.oldLine : line.newLine}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        <DialogFooter className="flex-wrap gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          {actions.map((action) => (
            <Button key={action.label} variant={action.variant ?? 'outline'} disabled={action.disabled} onClick={action.onSelect}>
              {action.label}
            </Button>
          ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
