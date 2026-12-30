import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { MAX_COLUMNS, MAX_ROWS, columnCount, rowCount } from '../lib/model';
import type { TableDraft } from '../use-table-draft';

const PICKER = 8;
const ARROWS: Record<string, readonly [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
const within = (value: number) => Math.min(PICKER, Math.max(1, value));

export function SizeStep({ draft, onDone }: { draft: TableDraft; onDone: () => void }) {
  const { t } = useTranslation();
  const rows = rowCount(draft.model);
  const columns = columnCount(draft.model);
  const picker = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<{ rows: number; columns: number } | null>(null);
  const shown = preview ?? { rows, columns };

  return (
    <div className="builder-scroll grid min-h-0 flex-1 gap-8 p-6 sm:grid-cols-[auto_minmax(0,1fr)]">
      <div className="flex flex-col gap-4">
        <p className="text-[13px] font-medium tabular-nums">{t('builders.table.size', shown)}</p>
        <div
          ref={picker}
          role="group"
          aria-label={t('builders.table.pickSize')}
          className="grid w-fit gap-1"
          style={{ gridTemplateColumns: `repeat(${PICKER}, 1.75rem)` }}
          onMouseLeave={() => setPreview(null)}
          onBlur={() => setPreview(null)}
          onKeyDown={(event) => {
            const move = ARROWS[event.key];
            if (!move) return;
            event.preventDefault();
            const next = { rows: within(shown.rows + move[0]), columns: within(shown.columns + move[1]) };
            picker.current?.querySelector<HTMLElement>(`[data-size="${next.rows}-${next.columns}"]`)?.focus();
            setPreview(next);
          }}
        >
          {Array.from({ length: PICKER * PICKER }, (_, index) => {
            const size = { rows: Math.floor(index / PICKER) + 1, columns: (index % PICKER) + 1 };
            const current = size.rows === within(rows) && size.columns === within(columns);
            return (
              <button
                key={index}
                type="button"
                data-size={`${size.rows}-${size.columns}`}
                aria-label={t('builders.table.size', size)}
                autoFocus={current}
                tabIndex={current ? 0 : -1}
                onMouseEnter={() => setPreview(size)}
                onClick={() => {
                  draft.resize(size.rows, size.columns);
                  onDone();
                }}
                className={cn('size-7 border', size.rows <= shown.rows && size.columns <= shown.columns ? 'border-primary bg-primary/15' : 'bg-background')}
              />
            );
          })}
        </div>
        <div className="flex gap-4">
          <CountField key={`rows-${rows}`} label={t('builders.table.rows')} value={rows} max={MAX_ROWS} onCommit={(value) => draft.resize(value, columns)} />
          <CountField key={`columns-${columns}`} label={t('builders.table.columns')} value={columns} max={MAX_COLUMNS} onCommit={(value) => draft.resize(rows, value)} />
        </div>
      </div>
      <label className="flex min-h-32 min-w-0 flex-col gap-4 text-[13px] font-medium">
        {t('builders.table.paste')}
        <textarea
          value=""
          onChange={() => undefined /* paste only */}
          onPaste={(event) => {
            event.preventDefault();
            const text = event.clipboardData.getData('text');
            if (!text.trim()) return;
            draft.replaceCells(text);
            onDone();
          }}
          placeholder={t('builders.table.pasteHint')}
          className="min-h-0 w-full flex-1 resize-none border border-dashed border-input bg-transparent p-3 font-normal outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      </label>
    </div>
  );
}

interface CountFieldProps {
  label: string;
  value: number;
  max: number;
  onCommit: (value: number) => void;
}

/** Applies on blur or Enter: typing "12" must not shrink the table to 1 on the way. */
function CountField({ label, value, max, onCommit }: CountFieldProps) {
  const id = useId();
  const [text, setText] = useState(String(value));
  const commit = () => {
    const parsed = Math.trunc(Number(text));
    const next = Number.isFinite(parsed) && parsed >= 1 ? Math.min(max, parsed) : value;
    setText(String(next));
    if (next !== value) onCommit(next);
  };
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="text-[13px]">
        {label}
      </label>
      <Input
        id={id}
        type="number"
        min={1}
        max={max}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => event.key === 'Enter' && !event.metaKey && !event.ctrlKey && commit()}
        className="h-7 w-16 px-2 tabular-nums"
      />
    </div>
  );
}
