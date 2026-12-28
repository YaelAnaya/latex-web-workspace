import { getRouteApi } from '@tanstack/react-router';
import { DownloadIcon, FileTextIcon, FileUpIcon, InboxIcon, LibraryBigIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DataTableFooter, type DataTableEmpty } from '@/components/app/DataTable';
import { Toaster } from '@/components/app/toast/Toaster';
import { Button } from '@/components/ui/button';
import { useLibrary, useReferenceProposals } from '@/features/library/api';
import { ConfirmDeleteReferences } from '@/features/library/components/ConfirmDeleteReferences';
import { ImportDialog } from '@/features/library/components/ImportDialog';
import { LibraryBulkActions, LibraryTable } from '@/features/library/components/LibraryTable';
import { PdfFilesDialog } from '@/features/library/components/PdfFilesDialog';
import { ProposalsPanel } from '@/features/library/components/ProposalsPanel';
import { ReferenceInspector } from '@/features/library/components/ReferenceInspector';
import { LIBRARY_SORT_KEYS, LIBRARY_TABS, useLibraryTableState, type LibraryTab } from '@/features/library/components/use-library-table';
import { isPdf } from '@/features/library/lib/reference-file';
import { useExportReferences } from '@/features/library/use-reference-actions';
import { QueryNoticeChip, QueryNoticeToast } from '@/features/shell/QueryNotice';
import { useQueryNotice } from '@/features/shell/use-query-notice';
import { FilterInput, RefreshButton, SelectionBar, SortMenu, ViewHeader, ViewTabs } from '@/features/shell/ViewHeader';
import type { Reference } from '@/lib/api-contract';

const route = getRouteApi('/app/shell/library');

/** /library: the shared reference bank (ADR-0007 §3) — table, import, export, inspector and "use in project". */
export function LibraryPage() {
  const { t } = useTranslation();
  const library = useLibrary();
  const table = useLibraryTableState(library.data);
  const [inspected, setInspected] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const pendingProposals = useReferenceProposals().data?.length ?? 0;
  // `?add=` keeps the import dialog open on that link until it is closed (a reload resumes it).
  const { add } = route.useSearch();
  const navigate = route.useNavigate();
  const closeImport = () => {
    setImporting(false);
    if (add !== undefined) void navigate({ search: {}, replace: true });
  };
  const [toDelete, setToDelete] = useState<Reference[] | null>(null);
  /** Files to file as PDFs of the library; null while its dialog is closed. */
  const [pdfs, setPdfs] = useState<File[] | null>(null);
  const exportRefs = useExportReferences();
  const notice = useQueryNotice(library);
  const selected = table.rows.filter((r) => table.selection.has(r.id));

  const importButton = (label: string, size?: 'sm') => (
    <Button size={size} onClick={() => setImporting(true)}>
      <FileUpIcon data-icon="inline-start" />
      {label}
    </Button>
  );
  const emptyCopy: DataTableEmpty =
    table.total === 0
      ? { illustration: 'library', title: t('views.library.empty'), description: t('views.library.emptyDescription'), actions: importButton(t('views.library.actions.import'), 'sm') }
      : { title: table.query ? t('views.library.noMatch', { query: table.query }) : t('views.noRowsInTab'), ghost: false };
  const empty = notice.failing && !notice.hasData ? { title: t('states.loadFailedTitle'), ghost: false } : emptyCopy;

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        // Dialogs are portals: their drops reach here through React, and are not for the page.
        if (!e.currentTarget.contains(e.target as Node) || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        const files = [...e.dataTransfer.files].filter(isPdf);
        if (files.length > 0) setPdfs(files);
      }}
    >
      <ViewHeader
        icon={LibraryBigIcon}
        title={t('views.library.title')}
        titleAddon={<QueryNoticeChip notice={notice} />}
        actions={
          <>
            <Button variant="outline" aria-pressed={reviewing} onClick={() => setReviewing(!reviewing)}>
              <InboxIcon data-icon="inline-start" />
              {t('views.library.proposals.title')}
              {pendingProposals > 0 && <span className="text-muted-foreground tabular-nums">{pendingProposals}</span>}
            </Button>
            <Button variant="outline" disabled={table.total === 0} onClick={() => setPdfs([])} title={t('views.library.pdf.title')}>
              <FileTextIcon data-icon="inline-start" />
              {t('views.library.pdf.section')}
            </Button>
            <Button variant="outline" disabled={table.total === 0} onClick={() => exportRefs()} title={t('views.library.actions.exportAll')}>
              <DownloadIcon data-icon="inline-start" />
              {t('views.library.actions.export')}
            </Button>
            {importButton(t('views.library.actions.import'))}
          </>
        }
        selecting={selected.length > 0}
        toolbar={
          selected.length > 0 ? (
            <SelectionBar count={selected.length} onClear={() => table.setSelection(new Set())}>
              <LibraryBulkActions selected={selected} onDone={() => table.setSelection(new Set())} onDelete={setToDelete} />
            </SelectionBar>
          ) : (
            <>
              <ViewTabs tabs={LIBRARY_TABS.map((id) => ({ id, label: t(`views.library.tabs.${id}`), count: table.counts[id] }))} value={table.tab} onChange={(id) => table.setTab(id as LibraryTab)} />
              <FilterInput value={table.query} onChange={table.setQuery} placeholder={t('views.library.filterPlaceholder')} />
              <SortMenu value={table.sort} onChange={table.setSort} options={LIBRARY_SORT_KEYS.map((key) => ({ key, label: t(`views.sortBy.${key}`) }))} />
              <RefreshButton onRefresh={() => void library.refetch()} pending={library.isFetching} />
            </>
          )
        }
      />
      <div className="flex min-h-0 flex-1">
        <main id="main" tabIndex={-1} className="min-h-0 min-w-0 flex-1 overflow-auto">
          <LibraryTable
            rows={table.pageRows}
            loading={library.isPending && !library.isError}
            selection={table.selection}
            onSelectionChange={table.setSelection}
            inspectedId={inspected}
            onInspect={(r) => {
              setReviewing(false);
              setInspected(r.id);
            }}
            onDelete={setToDelete}
            empty={empty}
          />
        </main>
        {reviewing ? (
          <ProposalsPanel onClose={() => setReviewing(false)} />
        ) : (
          inspected && <ReferenceInspector key={inspected} referenceId={inspected} onClose={() => setInspected(null)} onDelete={setToDelete} />
        )}
      </div>
      <DataTableFooter selected={table.selection.size} total={table.rows.length} pagination={table.pagination} />
      <QueryNoticeToast notice={notice} className="right-4 bottom-14" />
      {(importing || add !== undefined) && <ImportDialog key={add ?? 'manual'} initialLink={add} onClose={closeImport} />}
      {pdfs && <PdfFilesDialog references={library.data ?? []} initialFiles={pdfs} onClose={() => setPdfs(null)} />}
      <ConfirmDeleteReferences
        references={toDelete}
        onClose={() => setToDelete(null)}
        onDeleted={(ids) => {
          if (inspected && ids.includes(inspected)) setInspected(null);
          table.setSelection(new Set());
        }}
      />
      <Toaster />
    </div>
  );
}
