import { ChevronDownIcon, ChevronUpIcon, XIcon } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { ActionsDropdown } from '@/components/app/menu/ActionMenu';
import type { MenuEntry } from '@/components/app/menu/menu-entries';
import { Resizer } from '@/components/app/Resizer';
import { toolbarButton } from '@/features/shell/ViewHeader';
import { clamp } from '@/lib/clamp';
import { useElementSize } from '@/lib/use-element-size';
import { usePersistentState } from '@/lib/use-persistent-state';
import { cn } from '@/lib/utils';
import type { LibraryRow } from '../lib/library-row';
import type { ProposalDecisions } from '../use-proposal-decisions';
import { DecisionBar } from './DecisionControls';
import { ProposalDetail } from './ProposalDetail';
import { ReferenceDetail } from './ReferenceDetail';
import type { LibraryState } from './use-library-state';

const DEFAULT_WIDTH = 480;
const MIN_WIDTH = 340;
/** What the table always keeps. */
const TABLE_WIDTH = 400;

/** The table and, beside it, the open row. The width is remembered; dragging it almost shut closes the pane. */
export function DetailSplit({ state, menu, decisions, children }: { state: LibraryState; menu: (row: LibraryRow) => MenuEntry[]; decisions: ProposalDecisions; children: ReactNode }) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const room = useElementSize(box).width;
  const [width, setWidth] = usePersistentState('library.detail', DEFAULT_WIDTH);
  const max = Math.max(MIN_WIDTH, (room || TABLE_WIDTH + DEFAULT_WIDTH) - TABLE_WIDTH);
  const row = state.open;
  const at = row ? state.rows.findIndex((r) => r.id === row.id) : -1;
  const go = (to: number) => {
    state.setOpen(state.rows[to]!.id);
    state.pagination.setPage(Math.floor(to / state.pagination.pageSize));
  };
  return (
    <div ref={box} className="flex min-h-0 flex-1">
      {children}
      {row && (
        <>
          <Resizer
            orientation="vertical"
            label={t('views.library.inspector.width')}
            sign={-1}
            value={Math.min(width, max)}
            min={MIN_WIDTH}
            max={max}
            defaultValue={DEFAULT_WIDTH}
            onChange={setWidth}
            collapseAt={260}
            onCollapse={() => {
              setWidth(DEFAULT_WIDTH);
              state.setOpen(null);
            }}
          />
          <aside aria-label={t(row.kind === 'proposal' ? 'views.library.inspector.proposal' : 'views.library.inspector.label')} style={{ width: clamp(width, 240, max) }} className="flex shrink-0 flex-col bg-background">
            {/* 32px, on the same line as the table header beside it. */}
            <header className="flex h-8 shrink-0 items-center border-b border-border pr-1 pl-4">
              <h2 className="min-w-0 flex-1 truncate text-[13px]" title={row.citekey}>
                <span className="font-mono text-[12px]">{row.citekey}</span>
              </h2>
              <IconButton label={t('views.library.inspector.previous')} disabled={at <= 0} onClick={() => go(at - 1)}>
                <ChevronUpIcon strokeWidth={1.5} />
              </IconButton>
              <IconButton label={t('views.library.inspector.next')} disabled={at < 0 || at >= state.rows.length - 1} onClick={() => go(at + 1)}>
                <ChevronDownIcon strokeWidth={1.5} />
              </IconButton>
              <ActionsDropdown label={t('views.rowActions', { name: row.citekey })} entries={menu(row)} className={cn(toolbarButton, 'size-7 justify-center px-0')} />
              <IconButton label={t('views.library.inspector.close')} onClick={() => state.setOpen(null)}>
                <XIcon strokeWidth={1.5} />
              </IconButton>
            </header>
            {row.kind === 'proposal' && row.proposal.status === 'pending' && <DecisionBar proposal={row.proposal} decisions={decisions} />}
            <div key={row.id} className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-6">
              {row.kind === 'proposal' ? <ProposalDetail row={row} /> : <ReferenceDetail row={row} />}
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
