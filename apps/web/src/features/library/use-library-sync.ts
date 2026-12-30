import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@/components/app/toast/toast-store';
import { citationAt } from '@/features/bibliography/lib/cited';
import { formatAuthors, plainText } from '@/features/bibliography/lib/format';
import type { ServerIndex } from '@/features/bibliography/lib/merge';
import { EVENT_TYPES, useProjectEvents } from '@/features/editor-shell/lib/events';
import type { ProjectEditor } from '@/features/editor/lib/project-editor';
import type { Reference } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';
import { findingsQueryOptions } from '@/features/research/findings-api';
import { annotationsQueryOptions } from './annotations-api';
import { invalidateLibrary, projectReferencesQueryOptions, searchReferences, setReferenceUsage } from './api';
import { renderCitationCard } from './lib/citation-card';
import { libraryCompletionSource, type LibraryCompletionHooks } from './lib/completion';
import { keyId } from './lib/reference';
import { useLibraryErrorMessage } from './use-library-error';

const BIB_FILE = /\.bib$/i;
const TEX_FILE = /\.tex$/i;

/**
 * Library wiring of an open project (ADR-0007 phase 3):
 * - `project.changed` (`change: "library"`) refreshes the references the project uses, its
 *   `pliego.bib` state and the bibliography index; a `.bib` written on disk (e.g. `pliego.bib`
 *   regenerated) refreshes the index and the file state; a `.tex` write may change whether the root
 *   loads `pliego.bib`.
 * - Completion inside `\cite{…}` also offers library references the project does not know yet;
 *   picking one uses it in the project.
 * - Hovering a citation of the library shows its card instead of the server's.
 */
export function useLibrarySync(projectId: string, projectEditor: ProjectEditor): void {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const errorMessage = useLibraryErrorMessage();
  const keys = queryKeys.project(projectId);

  useProjectEvents(projectId, [EVENT_TYPES.PROJECT_CHANGED, EVENT_TYPES.DOCUMENT_CHANGED, EVENT_TYPES.FILE_CREATED, EVENT_TYPES.FILE_DELETED, EVENT_TYPES.FILE_RENAMED], (event) => {
    const data = event.data as Record<string, unknown>;
    if (event.type === EVENT_TYPES.PROJECT_CHANGED) {
      if (data['change'] === 'library') invalidateLibrary(queryClient, [projectId]);
      return;
    }
    const paths = ['path', 'from', 'to'].map((k) => data[k]).filter((v): v is string => typeof v === 'string');
    if (paths.some((p) => BIB_FILE.test(p))) {
      void queryClient.invalidateQueries({ queryKey: keys.bibliography() });
      void queryClient.invalidateQueries({ queryKey: keys.libraryFile() });
    } else if (paths.some((p) => TEX_FILE.test(p))) {
      void queryClient.invalidateQueries({ queryKey: keys.libraryFile() });
    }
  });

  // The completion source lives in CodeMirror state (created once per tab): it reads the latest hooks through a ref.
  const hooks = useRef<LibraryCompletionHooks | null>(null);
  useEffect(() => {
    hooks.current = {
      section: t('editor.bibliography.library.completionSection'),
      search: async (prefix, signal) => {
        // Keys TexLab already offers: the project's .bib files and pliego.bib (the references in use).
        const index = queryClient.getQueryData<ServerIndex>(keys.bibliography());
        const used = queryClient.getQueryData<Reference[]>(keys.references());
        const known = new Set([...(index?.entries ?? []).map((e) => keyId(e.key)), ...(used ?? []).map((r) => keyId(r.citekey))]);
        const page = await searchReferences(prefix, signal);
        return page.items
          .filter((r) => !known.has(keyId(r.citekey)))
          .map((r) => ({
            id: r.id,
            citekey: r.citekey,
            detail: [formatAuthors(r.author ? plainText(r.author) : null), r.year ? plainText(r.year) : null].filter(Boolean).join(', '),
            info: r.title ? plainText(r.title) : '',
          }));
      },
      use: (item) => {
        setReferenceUsage(projectId, item.id, true)
          .then(() => invalidateLibrary(queryClient, [projectId]))
          .catch((error: unknown) => toast({ tone: 'error', title: t('editor.bibliography.library.status.failed', { message: errorMessage(error) }) }));
      },
    };
  });
  useEffect(() => {
    projectEditor.setExtraCompletion(libraryCompletionSource(() => hooks.current));
    return () => projectEditor.setExtraCompletion(null);
  }, [projectEditor]);

  useEffect(() => {
    projectEditor.setHoverCard((state, pos) => {
      const hit = citationAt(state.doc.toString(), pos);
      if (!hit) return null;
      return (async () => {
        const references = await queryClient.ensureQueryData(projectReferencesQueryOptions(projectId));
        const reference = references.find((r) => keyId(r.citekey) === keyId(hit.key));
        if (!reference) return null;
        // The card is useful without them: a failure only leaves them out.
        const [annotations, findings] = await Promise.all([
          queryClient.fetchQuery({ ...annotationsQueryOptions(reference.id), staleTime: 30_000 }).catch(() => []),
          queryClient.fetchQuery({ ...findingsQueryOptions(projectId), staleTime: 30_000 }).catch(() => []),
        ]);
        const dom = renderCitationCard(
          { reference, annotations, findings },
          {
            openPdf: t(reference.file ? 'views.library.pdf.open' : 'views.library.reader.openNotes'),
            notes: t('views.library.reader.notes'),
            evidence: t('research.evidence'),
            page: (page) => t('editor.pdf.pageLabel', { page }),
            state: (f) => `${t(`research.kind.${f.kind}`)}, ${t(`research.status.${f.status}`)}`,
            more: (count) => t('research.more', { count }),
          },
          i18n.language,
        );
        return { from: hit.from, to: hit.to, dom };
      })();
    });
    return () => projectEditor.setHoverCard(null);
  }, [projectEditor, projectId, queryClient, t, i18n]);
}
