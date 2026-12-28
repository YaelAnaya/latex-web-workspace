import { BookOpenIcon, CalendarIcon, DownloadIcon, FileTextIcon, FolderInputIcon, KeyRoundIcon, ShapesIcon, Trash2Icon, TypeIcon, UsersIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DataTable, type DataColumn, type DataTableEmpty } from '@/components/app/DataTable';
import { ActionsDropdown } from '@/components/app/menu/ActionMenu';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { formatAuthors, plainText } from '@/features/bibliography/lib/format';
import { useFilteredProjects } from '@/features/projects/api';
import { toolbarButton } from '@/features/shell/ViewHeader';
import type { Reference } from '@/lib/api-contract';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { referenceFileUrl } from '../lib/reference-file';
import { useExportReferences, useReferenceMenu, useUseInProject } from '../use-reference-actions';

const STROKE = 1.5;

/** Bulk "Use in project" (one batch request), export and delete for the selected rows. */
export function LibraryBulkActions({ selected, onDone, onDelete }: { selected: Reference[]; onDone: () => void; onDelete: (refs: Reference[]) => void }) {
  const { t } = useTranslation();
  const projects = useFilteredProjects('active').data ?? [];
  const use = useUseInProject();
  const exportRefs = useExportReferences();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger disabled={use.pending} className={toolbarButton}>
          <FolderInputIcon aria-hidden strokeWidth={STROKE} className="size-4" />
          {t('views.library.actions.useInProject')}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 w-56 overflow-y-auto">
          <DropdownMenuLabel>{t('views.projects.title')}</DropdownMenuLabel>
          {projects.length === 0 ? (
            <DropdownMenuItem disabled>{t('views.library.actions.noProjects')}</DropdownMenuItem>
          ) : (
            projects.map((p) => (
              <DropdownMenuItem key={p.id} onSelect={() => use.run(selected, p, onDone)}>
                <span className="truncate">{p.displayName}</span>
              </DropdownMenuItem>
            ))
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <button type="button" onClick={() => exportRefs(selected)} className={toolbarButton}>
        <DownloadIcon aria-hidden strokeWidth={STROKE} className="size-4" />
        {t('views.library.actions.export')}
      </button>
      <button type="button" onClick={() => onDelete(selected)} className={cn(toolbarButton, 'text-error hover:text-error')}>
        <Trash2Icon aria-hidden strokeWidth={STROKE} className="size-4" />
        {t('views.library.actions.delete')}
      </button>
    </>
  );
}

function useColumns(): DataColumn<Reference>[] {
  const { t, i18n } = useTranslation();
  const c = (k: 'key' | 'type' | 'authors' | 'year' | 'title' | 'projects') => t(`views.library.columns.${k}`);
  return [
    {
      id: 'key',
      header: c('key'),
      icon: KeyRoundIcon,
      className: 'w-44',
      cell: (r) => (
        <span className="block w-40 truncate font-mono text-[12px] font-medium" title={r.citekey}>
          {r.citekey}
        </span>
      ),
    },
    {
      id: 'title',
      header: c('title'),
      icon: TypeIcon,
      // Takes the remaining width and truncates (max-w-0 lets a table cell shrink below its content).
      className: 'w-full max-w-0',
      cell: (r) => {
        const title = r.title ? plainText(r.title) : null;
        return (
          <span className={cn('block truncate', !title && 'text-muted-foreground')} title={title ?? undefined}>
            {title ?? t('views.library.untitled')}
          </span>
        );
      },
    },
    {
      id: 'authors',
      header: c('authors'),
      icon: UsersIcon,
      className: 'w-44',
      cell: (r) => {
        const authors = r.author ? plainText(r.author) : null;
        return authors ? (
          <span className="block w-40 truncate text-foreground/80" title={authors}>
            {formatAuthors(authors)}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        );
      },
    },
    { id: 'year', header: c('year'), icon: CalendarIcon, className: 'w-16', align: 'right', cell: (r) => <span className="tabular-nums">{r.year ? plainText(r.year) : <span className="text-muted-foreground">—</span>}</span> },
    { id: 'type', header: c('type'), icon: ShapesIcon, className: 'w-28', cell: (r) => <span className="font-mono text-[12px] text-muted-foreground">{r.entryType}</span> },
    {
      id: 'pdf',
      header: t('views.library.pdf.section'),
      icon: FileTextIcon,
      className: 'w-16',
      cell: (r) =>
        r.file ? (
          <a href={referenceFileUrl(r.id)} target="_blank" rel="noreferrer" aria-label={t('views.library.pdf.openOf', { key: r.citekey })} title={t('views.library.pdf.open')} className="inline-flex p-1 text-foreground/80 hover:text-primary">
            <FileTextIcon aria-hidden strokeWidth={STROKE} className="size-4" />
          </a>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
    {
      id: 'projects',
      header: c('projects'),
      icon: BookOpenIcon,
      className: 'w-24',
      align: 'right',
      cell: (r) =>
        r.projectCount > 0 ? (
          <span className="tabular-nums" title={t('views.library.projectCount', { count: r.projectCount })}>
            {formatNumber(r.projectCount, i18n.language)}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
  ];
}

export function LibraryTable({
  rows,
  loading,
  selection,
  onSelectionChange,
  inspectedId,
  onInspect,
  onDelete,
  empty,
}: {
  rows: readonly Reference[];
  loading: boolean;
  selection: ReadonlySet<string>;
  onSelectionChange: (next: Set<string>) => void;
  inspectedId: string | null;
  onInspect: (r: Reference) => void;
  onDelete: (refs: Reference[]) => void;
  empty: DataTableEmpty;
}) {
  const { t } = useTranslation();
  const columns = useColumns();
  const menu = useReferenceMenu({ onInspect, onDelete });
  // The inspected row reads as current (aria-current) and keeps a left rule.
  const marked = columns.map((col, i) =>
    i === 0
      ? {
          ...col,
          cell: (r: Reference) => (
            <span aria-current={r.id === inspectedId || undefined} className="relative block before:absolute before:top-1/2 before:-left-3 before:h-5 before:w-0.5 before:-translate-y-1/2 aria-[current]:before:bg-primary">
              {col.cell(r)}
            </span>
          ),
        }
      : col,
  );
  return (
    <DataTable
      ariaLabel={t('views.library.title')}
      rows={rows}
      columns={marked}
      getRowId={(r) => r.id}
      getRowLabel={(r) => r.citekey}
      onOpen={onInspect}
      selection={selection}
      onSelectionChange={onSelectionChange}
      rowActions={(r) => <ActionsDropdown label={t('views.rowActions', { name: r.citekey })} entries={menu(r)} className={cn(toolbarButton, 'size-8 justify-center px-0')} />}
      rowMenu={menu}
      empty={empty}
      loading={loading}
    />
  );
}
