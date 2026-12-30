import { getRouteApi } from '@tanstack/react-router';
import { DownloadIcon, FileTextIcon, FileUpIcon, InboxIcon, LibraryBigIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DataTableFooter, type DataTableEmpty } from '@/components/app/DataTable';
import { Toaster } from '@/components/app/toast/Toaster';
import { Button } from '@/components/ui/button';
import { ConfirmDeleteReferences } from '@/features/library/components/ConfirmDeleteReferences';
import { BatchDecision } from '@/features/library/components/DecisionControls';
import { DetailSplit } from '@/features/library/components/DetailPane';
import { ImportDialog } from '@/features/library/components/ImportDialog';
import { LibraryBulkActions, LibraryTable } from '@/features/library/components/LibraryTable';
import { FilterMenu, ViewMenu } from '@/features/library/components/LibraryToolbar';
import { PdfFilesDialog } from '@/features/library/components/PdfFilesDialog';
import { useLibraryState } from '@/features/library/components/use-library-state';
import { LIBRARY_SORT_KEYS } from '@/features/library/lib/library-row';
import { isPdf } from '@/features/library/lib/reference-file';
import { useProposalDecisions } from '@/features/library/use-proposal-decisions';
import { useExportReferences, useRowMenu } from '@/features/library/use-reference-actions';
import { QueryNoticeChip, QueryNoticeToast } from '@/features/shell/QueryNotice';
import { useQueryNotice } from '@/features/shell/use-query-notice';
import { FilterInput, RefreshButton, SelectionBar, SortMenu, ViewHeader } from '@/features/shell/ViewHeader';
import type { Reference } from '@/lib/api-contract';

const route = getRouteApi('/app/shell/library');

/** /library: the shared reference bank (ADR-0007 §3) and what agents propose for it (ADR-0011), in one table with the detail beside it. */
export function LibraryPage() {
  const { t } = useTranslation();
  const state = useLibraryState();
  const { library, proposals } = state;
  const decisions = useProposalDecisions(state);
  const [importing, setImporting] = useState(false);
  // `?add=` keeps the import dialog open on that link until it is closed (a reload resumes it).
  const { add } = route.useSearch();
  const navigate = route.useNavigate();
  const closeImport = () => {
    setImporting(false);
    if (add !== undefined) void navigate({ search: ({ add: _, ...rest }) => rest, replace: true });
  };
  const [toDelete, setToDelete] = useState<Reference[] | null>(null);
  /** Files to file as PDFs of the library; null while its dialog is closed. */
  const [pdfs, setPdfs] = useState<File[] | null>(null);
  const exportRefs = useExportReferences();
  const reviewing = state.view === 'proposals';
  const source = reviewing ? proposals : library;
  const notice = useQueryNotice(source);
  const none = (library.data?.length ?? 0) === 0;
  const { selected } = state;
  const menu = useRowMenu({ selected, onOpen: (r) => state.setOpen(r.id), onDelete: setToDelete, decisions });
  const clear = () => state.setSelection(new Set());

  const importButton = (label: string, size?: 'sm') => (
    <Button size={size} onClick={() => setImporting(true)}>
      <FileUpIcon data-icon="inline-start" />
      {label}
    </Button>
  );
  const emptyCopy = (): DataTableEmpty => {
    if (state.total > 0 || state.filters.years || state.active.fields.length > 0) {
      const filtered = state.filters.years !== null || state.active.fields.length > 0;
      return {
        title: state.query ? t('views.library.noMatch', { query: state.query }) : t('views.library.filters.noRows'),
        actions: filtered && (
          <button type="button" onClick={state.clearFilters} className="text-primary hover:underline focus-visible:underline">
            {t('views.library.filters.clear')}
          </button>
        ),
        ghost: false,
      };
    }
    if (reviewing) return { title: t(state.status === 'pending' ? 'views.library.proposals.empty' : 'views.library.proposals.emptyDecided'), ghost: false };
    if (!none) return { title: t('views.noRowsInTab'), ghost: false };
    return { illustration: 'library', title: t('views.library.empty'), description: t('views.library.emptyDescription'), actions: importButton(t('views.library.actions.import'), 'sm') };
  };
  const empty = notice.failing && !notice.hasData ? { title: t('states.loadFailedTitle'), ghost: false } : emptyCopy();
  const references = selected.flatMap((r) => (r.kind === 'reference' ? [r.reference] : []));
  const pending = selected.flatMap((r) => (r.kind === 'proposal' && r.proposal.status === 'pending' ? [r.proposal] : []));

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      onKeyDown={(e) => {
        // Menus, popovers and dialogs are portals and close themselves; the fields use Escape too.
        if (e.key !== 'Escape' || e.defaultPrevented || !e.currentTarget.contains(e.target as Node) || (e.target as HTMLElement).closest('input, textarea, [contenteditable="true"], [data-dragging]')) return;
        if (selected.length > 0) clear();
        else state.setOpen(null);
      }}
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
            {/* The view menu lists them too; this says that something waits for a decision. */}
            {state.pendingCount > 0 && !reviewing && (
              <Button variant="outline" onClick={() => state.setView('proposals')}>
                <InboxIcon data-icon="inline-start" />
                {t('views.library.proposals.title')}
                <span className="text-muted-foreground tabular-nums">{state.pendingCount}</span>
              </Button>
            )}
            <Button variant="outline" disabled={none} onClick={() => setPdfs([])} title={t('views.library.pdf.title')}>
              <FileTextIcon data-icon="inline-start" />
              {t('views.library.pdf.section')}
            </Button>
            <Button variant="outline" disabled={none} onClick={() => exportRefs()} title={t('views.library.actions.exportAll')}>
              <DownloadIcon data-icon="inline-start" />
              {t('views.library.actions.export')}
            </Button>
            {importButton(t('views.library.actions.import'))}
          </>
        }
        selecting={selected.length > 0}
        toolbar={
          selected.length > 0 ? (
            <SelectionBar count={selected.length} onClear={clear}>
              {reviewing ? pending.length > 0 && <BatchDecision proposals={pending} decisions={decisions} /> : <LibraryBulkActions selected={references} onDone={clear} onDelete={setToDelete} />}
            </SelectionBar>
          ) : (
            <>
              <ViewMenu state={state} />
              <FilterMenu state={state} />
              <FilterInput value={state.query} onChange={state.setQuery} placeholder={t('views.library.filterPlaceholder')} />
              <SortMenu value={state.sort} onChange={state.setSort} options={LIBRARY_SORT_KEYS.map((key) => ({ key, label: t(`views.sortBy.${key}`) }))} />
              <RefreshButton onRefresh={() => void source.refetch()} pending={source.isFetching} />
            </>
          )
        }
      />
      <DetailSplit state={state} menu={menu} decisions={decisions}>
        <main id="main" tabIndex={-1} className="min-h-0 min-w-0 flex-1 overflow-auto">
          <LibraryTable state={state} menu={menu} loading={source.isPending && !source.isError} empty={empty} />
        </main>
      </DetailSplit>
      <DataTableFooter selected={state.selection.size} total={state.rows.length} pagination={state.pagination} />
      <QueryNoticeToast notice={notice} className="right-4 bottom-14" />
      {(importing || add !== undefined) && <ImportDialog key={add ?? 'manual'} initialLink={add} onClose={closeImport} />}
      {pdfs && <PdfFilesDialog references={library.data ?? []} initialFiles={pdfs} onClose={() => setPdfs(null)} />}
      <ConfirmDeleteReferences references={toDelete} onClose={() => setToDelete(null)} onDeleted={clear} />
      <Toaster />
    </div>
  );
}
