import { Link } from '@tanstack/react-router';
import { DownloadIcon, FileTextIcon, FolderInputIcon, StarIcon, Trash2Icon } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { DataTable, type DataColumn, type DataTableEmpty } from '@/components/app/DataTable';
import { ActionsDropdown } from '@/components/app/menu/ActionMenu';
import type { MenuEntry } from '@/components/app/menu/menu-entries';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { formatAuthors } from '@/features/bibliography/lib/format';
import { useFilteredProjects } from '@/features/projects/api';
import { toolbarButton } from '@/features/shell/ViewHeader';
import type { Reference } from '@/lib/api-contract';
import { formatDateTime, formatNumber, formatRelativeTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { LibraryRow, LibrarySortKey } from '../lib/library-row';
import { TAG_DOT } from '../lib/organise';
import { useEntryType } from '../use-entry-type';
import { useExportReferences, useUseInProject } from '../use-reference-actions';
import { OrganisePopover } from './OrganisePopover';
import type { LibraryState } from './use-library-state';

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
      <OrganisePopover references={selected} className={toolbarButton} />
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

const NONE = <span className="text-muted-foreground">—</span>;

/** Same columns for references and proposals; a proposal has no PDF, and names the project it was found for. */
function useColumns(proposals: boolean, tagged: boolean, filtered: { project: boolean; type: boolean; years: boolean; tags: boolean }): DataColumn<LibraryRow>[] {
  const { t, i18n } = useTranslation();
  const typeLabel = useEntryType();
  const { project, type, years, tags } = filtered;
  return useMemo(() => {
    const c = (k: 'key' | 'type' | 'authors' | 'year' | 'title' | 'projects' | 'project' | 'added') => t(`views.library.columns.${k}`);
    const text = (value: string | null, className?: string) =>
      value ? (
        <span className={className} title={value}>
          {value}
        </span>
      ) : (
        NONE
      );
    const columns: DataColumn<LibraryRow>[] = [
      { id: 'key', header: c('key'), size: 168, minSize: 88, sortable: true, cell: (r) => text(r.citekey, 'font-mono text-[12px]') },
      { id: 'title', header: c('title'), size: 220, fill: true, sortable: true, cell: (r) =>
          r.kind === 'reference' && r.reference.favorite ? (
            <span className="flex min-w-0 items-center gap-1.5">
              <StarIcon role="img" aria-label={t('views.library.organise.favorite')} strokeWidth={STROKE} className="size-3.5 shrink-0 fill-current text-warning" />
              <span className="truncate" title={r.title ?? undefined}>
                {r.title ?? '—'}
              </span>
            </span>
          ) : (
            text(r.title)
          ) },
      { id: 'authors', header: c('authors'), size: 168, minSize: 88, sortable: true, yields: 4, cell: (r) => (r.authors ? <span title={r.authors}>{formatAuthors(r.authors)}</span> : NONE) },
      { id: 'year', header: c('year'), size: 72, minSize: 64, align: 'right', sortable: true, yields: 5, filtered: years, cell: (r) => text(r.year, 'tabular-nums') },
      { id: 'type', header: c('type'), size: 128, minSize: 80, sortable: true, yields: 1, filtered: type, cell: (r) => <span className="text-muted-foreground">{typeLabel(r.entryType)}</span> },
    ];
    if (proposals) {
      columns.push({ id: 'projects', header: c('project'), size: 152, minSize: 88, sortable: true, yields: 3, cell: (r) => text(r.projects[0]?.displayName ?? null) });
    } else {
      if (tagged)
        columns.push({
          id: 'tags',
          header: t('views.library.organise.tags'),
          size: 136,
          minSize: 72,
          yields: 1.5,
          filtered: tags,
          cell: (r) =>
            r.kind === 'reference' && r.reference.tags.length > 0 ? (
              <span title={r.reference.tags.map((tag) => tag.name).join(', ')}>
                {r.reference.tags.map((tag) => (
                  <span key={tag.id} className="mr-2.5 whitespace-nowrap">
                    <span aria-hidden className={cn('mr-1.5 inline-block size-2 rounded-full', TAG_DOT[tag.color])} />
                    {tag.name}
                  </span>
                ))}
              </span>
            ) : (
              NONE
            ),
        });
      columns.push(
        {
          id: 'pdf',
          header: t('views.library.pdf.section'),
          size: 64,
          minSize: 56,
          yields: 3,
          cell: (r) =>
            r.kind === 'reference' && r.reference.file ? (
              <Link
                to="/library/$referenceId/read"
                params={{ referenceId: r.id }}
                aria-label={t('views.library.pdf.openOf', { key: r.citekey })}
                title={t('views.library.pdf.open')}
                className="inline-flex p-1 align-middle text-foreground/80 hover:text-primary"
              >
                <FileTextIcon aria-hidden strokeWidth={STROKE} className="size-4" />
              </Link>
            ) : (
              NONE
            ),
        },
        {
          id: 'projects',
          header: c('projects'),
          size: 104,
          minSize: 72,
          align: 'right',
          sortable: true,
          yields: 2,
          filtered: project,
          cell: (r) =>
            r.projects.length > 0 ? (
              <span className="tabular-nums" title={r.projects.map((p) => p.displayName).join(', ')}>
                {formatNumber(r.projects.length, i18n.language)}
              </span>
            ) : (
              NONE
            ),
        },
      );
    }
    columns.push({
      id: 'added',
      header: c('added'),
      size: 144,
      minSize: 88,
      sortable: true,
      yields: 0,
      cell: (r) => (
        <time dateTime={r.added} title={formatDateTime(r.added, i18n.language)} className="text-muted-foreground tabular-nums">
          {formatRelativeTime(r.added, i18n.language)}
        </time>
      ),
    });
    return columns;
  }, [t, i18n.language, typeLabel, proposals, tagged, project, type, years, tags]);
}

export function LibraryTable({ state, menu, loading, empty }: { state: LibraryState; menu: (row: LibraryRow) => MenuEntry[]; loading: boolean; empty: DataTableEmpty }) {
  const { t } = useTranslation();
  const proposals = state.view === 'proposals';
  const columns = useColumns(proposals, state.tagged, { tags: state.filters.values.tag.size > 0, project: state.filters.values.project.size > 0, type: state.filters.values.type.size > 0, years: state.filters.years !== null });
  return (
    <DataTable<LibraryRow, LibrarySortKey>
      id={proposals ? 'proposals' : 'library'}
      key={proposals ? 'proposals' : 'library'}
      ariaLabel={t(proposals ? 'views.library.proposals.title' : 'views.library.title')}
      rows={state.pageRows}
      columns={columns}
      getRowId={(r) => r.id}
      getRowLabel={(r) => r.citekey}
      onOpen={(r) => state.setOpen(r.id)}
      currentId={state.open?.id ?? null}
      selection={state.selection}
      onSelectionChange={state.setSelection}
      sort={state.sort}
      onSortChange={state.setSort}
      rowActions={(r) => <ActionsDropdown label={t('views.rowActions', { name: r.citekey })} entries={menu(r)} className={cn(toolbarButton, 'size-8 justify-center px-0')} />}
      rowMenu={menu}
      empty={empty}
      loading={loading}
    />
  );
}
