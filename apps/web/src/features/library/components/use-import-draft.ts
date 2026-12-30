/**
 * The import dialog's state: rows from pasted links and BibTeX, the server's preview of them, the
 * resolution of each conflict, and the import itself.
 *
 * Links are looked up at once (ADR-0009); their citations join the draft as entries. Every change
 * to the entries asks the server for a preview of the whole draft, which says, entry by entry,
 * whether it is new, already in the library, or in conflict. Nothing is written before `apply`.
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@/components/app/toast/toast-store';
import type { ImportPreview, ImportResolution, ImportResult } from '@/lib/api-contract';
import { queryKeys } from '@/lib/query-keys';
import { lookupLinks, previewImport, useImportLibrary } from '../api';
import { draftBibtex, entryRow, importedReferences, isBibtex, matchPreview, resolvable, splitBibtex, type DraftRow, type Imported, type RowPreview } from '../lib/import-draft';
import { convertCitations } from '../lib/citation-formats';
import { MAX_LINKS, splitLinks } from '../lib/link-resolver';

/** The API's limit (`IMPORT_MAX_BYTES`): checked here first so a huge paste fails fast. */
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;

const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

let uidSeq = 0;
const nextUid = () => `row-${++uidSeq}`;

/** The file as UTF-8 text (FileReader: also available where `Blob.text()` is not, e.g. jsdom). */
function readText(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsText(file, 'utf-8');
  });
}

export type ImportPhase = 'editing' | 'applying' | 'done';

export interface ImportDraft {
  rows: DraftRow[];
  /** Server preview of each entry row, by uid. */
  previewOf: (uid: string) => RowPreview;
  /** The preview of the current draft is on its way. */
  checking: boolean;
  previewError: unknown;
  /** Links still being looked up. */
  looking: number;
  tooLarge: boolean;
  /** Entries the import would write: new ones and conflicts set to replace. */
  toImport: number;
  counts: { identical: number; conflict: number; failed: number };
  resolutionOf: (citekey: string) => ImportResolution;
  resolve: (citekey: string, value: ImportResolution) => void;
  addText: (text: string) => void;
  addFile: (file: File) => void;
  remove: (uid: string) => void;
  phase: ImportPhase;
  canApply: boolean;
  apply: () => void;
  applyError: unknown;
  result: ImportResult | null;
  imported: Imported | null;
}

/**
 * `animate` wraps every structural change (rows appearing, resolving, leaving; the switch to the
 * next step) so the dialog can morph it. `initialLink` is looked up on open (the `?add=` deep link).
 */
export function useImportDraft({ animate, initialLink }: { animate: (update: () => void) => void; initialLink?: string }): ImportDraft {
  const { t } = useTranslation();
  const [rows, setRows] = useState<DraftRow[]>([]);
  const [choices, setChoices] = useState<Record<string, ImportResolution>>({});
  const [done, setDone] = useState<{ result: ImportResult; imported: Imported } | null>(null);
  const apply = useImportLibrary();
  const bibtex = useMemo(() => draftBibtex(rows), [rows]);
  const tooLarge = useMemo(() => utf8Bytes(bibtex) > IMPORT_MAX_BYTES, [bibtex]);
  const latest = useRef(bibtex);
  useEffect(() => {
    latest.current = bibtex;
  });
  const animateRef = useRef(animate);
  useEffect(() => {
    animateRef.current = animate;
  });

  const preview = useQuery({
    queryKey: queryKeys.importPreview(bibtex),
    queryFn: ({ signal }) => previewImport(bibtex, signal),
    enabled: bibtex.length > 0 && !tooLarge && done === null,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    retry: false,
  });
  const current: ImportPreview | undefined = bibtex.length > 0 ? preview.data : undefined;
  const fresh = current !== undefined && !preview.isPlaceholderData;
  const previews = useMemo(() => matchPreview(rows, current), [rows, current]);

  // ── adding rows ──
  const lookups = useRef(new Set<AbortController>());
  useEffect(() => {
    const running = lookups.current;
    return () => running.forEach((c) => c.abort());
  }, []);

  /** Looks the links up together; returns how to cancel them (abort and drop their rows). */
  const addLinks = (text: string) => {
    const all = splitLinks(text);
    const links = all.slice(0, MAX_LINKS);
    const pending = links.map((input) => ({ uid: nextUid(), kind: 'pending' as const, input }));
    const extra: DraftRow[] = all.length > MAX_LINKS ? [{ uid: nextUid(), kind: 'failure', input: '', code: 'too-many' }] : [];
    animateRef.current(() => setRows((r) => [...r, ...pending, ...extra]));
    const controller = new AbortController();
    lookups.current.add(controller);
    const mine = new Set(pending.map((p) => p.uid));
    const settle = (resolveRow: (row: Extract<DraftRow, { kind: 'pending' }>) => DraftRow[]) =>
      animateRef.current(() => setRows((r) => r.flatMap((row) => (row.kind === 'pending' && mine.has(row.uid) ? resolveRow(row) : [row]))));

    void lookupLinks(links.join(' '), { signal: controller.signal, payload: latest.current })
      .then(({ placements, failures }) => {
        if (controller.signal.aborted) return;
        const failed = new Map(failures.map((f) => [f.input, f.code]));
        // Lookups run in order: the placements are the links that did not fail, in the same order.
        const placed = new Map(links.filter((l) => !failed.has(l)).map((l, i) => [l, placements[i]]));
        settle((row) => {
          const code = failed.get(row.input);
          if (code) return [{ uid: row.uid, kind: 'failure', input: row.input, code }];
          const placement = placed.get(row.input);
          if (!placement) return [];
          // Matched by title only (the library's reference has no DOI): it goes to the preview, where it can replace that reference.
          if (placement.kind === 'existing' && placement.match !== 'title') return [{ uid: row.uid, kind: 'known', input: row.input, reference: placement.reference }];
          return [entryRow(row.uid, placement.bibtex)];
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) settle((row) => [{ uid: row.uid, kind: 'failure', input: row.input, code: 'network' }]);
      })
      .finally(() => lookups.current.delete(controller));

    return () => {
      controller.abort();
      setRows((r) => r.filter((row) => !mine.has(row.uid) && !extra.includes(row)));
    };
  };

  const addBibtex = (text: string, source: string) => {
    const { entries, malformed } = splitBibtex(text);
    const added: DraftRow[] = [
      ...entries.map((entry) => entryRow(nextUid(), entry)),
      ...malformed.map((line): DraftRow => ({ uid: nextUid(), kind: 'failure', input: source, code: 'malformed', line })),
    ];
    if (added.length === 0) added.push({ uid: nextUid(), kind: 'failure', input: source, code: 'no-entries' });
    animateRef.current(() => setRows((r) => [...r, ...added]));
  };

  /** RIS or CSL-JSON (ADR-0016): it joins the draft as BibTeX. */
  const addConverted = (text: string, source: string): boolean => {
    const converted = convertCitations(text);
    if (!converted) return false;
    addBibtex(converted.bibtex, source);
    if (converted.lossy > 0) toast({ tone: 'info', title: t('views.library.import.lossyType', { count: converted.lossy }) });
    return true;
  };

  const addText = (text: string) => {
    const trimmed = text.replace(/^\uFEFF/, '').trim();
    if (!trimmed || addConverted(trimmed, '')) return;
    if (isBibtex(trimmed)) addBibtex(trimmed, '');
    else addLinks(trimmed);
  };

  const fail = (input: string, code: 'too-large' | 'read-failed') => animateRef.current(() => setRows((r) => [...r, { uid: nextUid(), kind: 'failure', input, code }]));
  const addFile = (file: File) => {
    if (file.size > IMPORT_MAX_BYTES) return fail(file.name, 'too-large');
    readText(file).then(
      (text) => {
        const clean = text.replace(/^\uFEFF/, '');
        if (addConverted(clean, file.name)) return;
        if (isBibtex(clean)) addBibtex(clean, file.name);
        else animateRef.current(() => setRows((r) => [...r, { uid: nextUid(), kind: 'failure', input: file.name, code: 'no-entries' }]));
      },
      () => fail(file.name, 'read-failed'),
    );
  };

  const start = useRef(addLinks);
  useEffect(() => {
    start.current = addLinks;
  });
  useEffect(() => {
    if (!initialLink) return;
    return start.current(initialLink);
  }, [initialLink]);

  // ── what the import would do ──
  const entryRows = rows.filter((r) => r.kind === 'entry');
  const items = entryRows.map((r) => previews.get(r.uid)?.item);
  const resolutionOf = (citekey: string) => choices[citekey] ?? 'skip';
  const toImport = items.filter((i) => i?.status === 'new').length + items.filter((i) => resolvable(i) && resolutionOf(i.citekey) === 'replace').length;
  const looking = rows.filter((r) => r.kind === 'pending').length;
  const checking = bibtex.length > 0 && !tooLarge && (!fresh || preview.isFetching);
  const canApply = done === null && !apply.isPending && looking === 0 && !checking && fresh && toImport > 0;

  return {
    rows,
    previewOf: (uid) => previews.get(uid) ?? {},
    checking,
    previewError: fresh || bibtex.length === 0 ? null : preview.error,
    looking,
    tooLarge,
    toImport,
    counts: {
      identical: items.filter((i) => i?.status === 'identical').length + rows.filter((r) => r.kind === 'known').length,
      conflict: items.filter((i) => resolvable(i)).length,
      failed: rows.filter((r) => r.kind === 'failure').length,
    },
    resolutionOf,
    resolve: (citekey, value) => setChoices((c) => ({ ...c, [citekey]: value })),
    addText,
    addFile,
    remove: (uid) => animateRef.current(() => setRows((r) => r.filter((row) => row.uid !== uid))),
    phase: done ? 'done' : apply.isPending ? 'applying' : 'editing',
    canApply,
    apply: () => {
      if (!canApply || !current) return;
      const resolutions = Object.fromEntries(current.items.filter(resolvable).map((i) => [i.citekey, resolutionOf(i.citekey)]));
      const known = rows.flatMap((r) => (r.kind === 'known' ? [r.reference] : []));
      apply.mutate(
        { bibtex, resolutions },
        { onSuccess: (result) => animateRef.current(() => setDone({ result, imported: importedReferences(current, resolutions, known) })) },
      );
    },
    applyError: apply.error,
    result: done?.result ?? null,
    imported: done?.imported ?? null,
  };
}
