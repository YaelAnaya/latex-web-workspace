import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleCheckIcon, TriangleAlertIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { previewImport, useImportLibrary, useSetUsage } from '@/features/library/api';
import { ReviewStep } from '@/features/library/components/ImportReview';
import { useLibraryErrorMessage } from '@/features/library/use-library-error';
import type { ImportItem, ImportPreview, ImportResolution } from '@/lib/api-contract';
import { chosenKeys, keyId, landedReferences, planMove, removalRanges, STAY_REASON, type MovePlan, type SourceFile, type StayReason } from '../lib/move';
import { FAILURE_MESSAGE_KEY, type BibliographyActions } from '../use-bibliography-actions';

const STROKE = 1.5;
/** The API's limit of one usage request (`BATCH_MAX`). */
const USAGE_MAX = 500;

const STAY_KEY = {
  [STAY_REASON.MACRO]: 'editor.bibliography.move.stay.macro',
  [STAY_REASON.CROSSREF]: 'editor.bibliography.move.stay.crossref',
  [STAY_REASON.DUPLICATE]: 'editor.bibliography.move.stay.duplicate',
} as const satisfies Record<StayReason, string>;

interface Outcome {
  /** References now in the library and in use in the project. */
  moved: number;
  /** Entries still in the project's `.bib` files. */
  left: number;
  /** Files with unsaved edits: the `.bib` files the entries left, and the root `.tex` if it now loads `pliego.bib`. */
  edited: string[];
  /** A file that could not be edited: its entries now repeat those of `pliego.bib`. */
  problem: string | null;
}

type Step =
  | { kind: 'reading' }
  | { kind: 'unavailable'; message: string }
  | { kind: 'review'; files: SourceFile[]; plan: MovePlan; preview: ImportPreview | null }
  | { kind: 'done'; outcome: Outcome };

const resolvable = (item: ImportItem) => item.status === 'conflict' && !!item.existingId;

/**
 * "Move to the library" (ADR-0010): the entries of the project's own `.bib` files are registered
 * in the library, used in the project and taken out of those files.
 *
 * Order matters, so that stopping halfway never loses a reference: the library is written first
 * (import, all or nothing), then the project's usage (which generates `pliego.bib`), and only then
 * the editor buffers, as undoable edits left unsaved. Running it again finishes what is missing.
 */
export function MoveToLibraryDialog({
  projectId,
  files: paths,
  rootTex,
  libraryPath,
  actions,
  onClose,
}: {
  projectId: string;
  /** The project's own `.bib` files. */
  files: readonly string[];
  /** The root `.tex`, to make it load `pliego.bib`; `null` when the project has none. */
  rootTex: string | null;
  libraryPath: string | undefined;
  actions: BibliographyActions;
  /** `moved`: something went to the library. */
  onClose: (moved: boolean) => void;
}) {
  const { t } = useTranslation();
  const errorMessage = useLibraryErrorMessage();
  const importLibrary = useImportLibrary();
  const usage = useSetUsage();
  const [step, setStep] = useState<Step>({ kind: 'reading' });
  const [resolutions, setResolutions] = useState<Record<string, ImportResolution>>({});
  const [error, setError] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      if (actions.isReadOnly()) return setStep({ kind: 'unavailable', message: t(FAILURE_MESSAGE_KEY['read-only']) });
      const files: SourceFile[] = [];
      for (const path of paths) {
        const text = await actions.readFile(path);
        if (text === null) return setStep({ kind: 'unavailable', message: t('editor.bibliography.move.readFailed', { path }) });
        files.push({ path, text });
      }
      const plan = planMove(files);
      if (plan.candidates.length === 0) return setStep({ kind: 'review', files, plan, preview: null });
      try {
        const preview = await previewImport(plan.payload);
        setResolutions(Object.fromEntries(preview.items.filter(resolvable).map((i) => [i.citekey, 'skip' as const])));
        setStep({ kind: 'review', files, plan, preview });
      } catch (failure) {
        setStep({ kind: 'unavailable', message: errorMessage(failure) });
      }
    })();
  }, [actions, errorMessage, paths, t]);

  const move = async (files: SourceFile[], plan: MovePlan, preview: ImportPreview) => {
    setError(null);
    setMoving(true);
    try {
      const chosen = chosenKeys(preview.items, resolutions);
      // 1. The library, as it stands now (a second attempt finds the first one's import done):
      //    entries it already has need no import.
      let standing: ImportItem[];
      try {
        standing = (await previewImport(plan.payload)).items;
        const writes = standing.some((i) => i.status === 'new' || (i.status === 'conflict' && resolutions[i.citekey] === 'replace'));
        if (writes) {
          await importLibrary.mutateAsync({ bibtex: plan.payload, resolutions });
          standing = (await previewImport(plan.payload)).items;
        }
      } catch (failure) {
        return setError(t('editor.bibliography.move.failed.import', { message: errorMessage(failure) }));
      }
      // 2. The project's usage, of what really landed.
      const landed = landedReferences(standing, chosen);
      try {
        const ids = [...new Set(landed.values())];
        for (let at = 0; at < ids.length; at += USAGE_MAX) await usage.mutateAsync({ referenceIds: ids.slice(at, at + USAGE_MAX), projectId, used: true });
      } catch (failure) {
        return setError(t('editor.bibliography.move.failed.usage', { message: errorMessage(failure) }));
      }
      // 3. The buffers: the moved entries leave their files, and the root file loads pliego.bib.
      const edited: string[] = [];
      let problem: string | null = null;
      for (const file of files) {
        const moved = plan.candidates.filter((c) => c.path === file.path && landed.has(keyId(c.key)));
        if (moved.length === 0) continue;
        const result = await actions.removeRanges(file.path, file.text, removalRanges(file.text, moved));
        if (result.ok) edited.push(file.path);
        else problem ??= t('editor.bibliography.move.failed.edit', { path: file.path, message: t(FAILURE_MESSAGE_KEY[result.reason]) });
      }
      if (rootTex !== null && landed.size > 0 && (await actions.loadLibraryFile(rootTex, libraryPath)).ok && !edited.includes(rootTex)) edited.push(rootTex);
      const total = plan.candidates.length + plan.staying.length;
      setStep({ kind: 'done', outcome: { moved: landed.size, left: total - landed.size, edited, problem } });
    } finally {
      setMoving(false);
    }
  };

  const done = step.kind === 'done' ? step.outcome : null;
  return (
    <Dialog open onOpenChange={(open) => !open && !moving && onClose((done?.moved ?? 0) > 0)}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-4 sm:max-w-[640px]">
        <DialogHeader>
          <DialogTitle>{done ? t('editor.bibliography.move.doneTitle') : t('editor.bibliography.move.title')}</DialogTitle>
          {!done && <DialogDescription>{t('editor.bibliography.move.description')}</DialogDescription>}
        </DialogHeader>

        {step.kind === 'reading' && (
          <p role="status" className="text-[13px] text-muted-foreground">
            {t('editor.bibliography.move.reading')}
          </p>
        )}

        {step.kind === 'unavailable' && (
          <>
            <p role="alert" className="text-[13px] text-pretty text-error">
              {step.message}
            </p>
            <DialogFooter>
              <Button type="button" onClick={() => onClose(false)}>
                {t('common.close')}
              </Button>
            </DialogFooter>
          </>
        )}

        {step.kind === 'review' && (
          <>
            {step.plan.staying.length > 0 && <StayingNote staying={step.plan.staying} />}
            {step.preview ? (
              <ReviewStep
                preview={step.preview}
                resolutions={resolutions}
                onResolve={(key, value) => setResolutions((r) => ({ ...r, [key]: value }))}
                onResolveAll={(value) => setResolutions((r) => Object.fromEntries(Object.keys(r).map((k) => [k, value])))}
                error={error}
                pending={moving}
                onBack={() => onClose(false)}
                onApply={() => void move(step.files, step.plan, step.preview!)}
                withIdentical
                labels={{
                  back: t('common.cancel'),
                  apply: (count) => t('editor.bibliography.move.apply', { count }),
                  applying: t('editor.bibliography.move.applying'),
                  nothing: t('editor.bibliography.move.nothing'),
                  note: t('editor.bibliography.move.note'),
                }}
              />
            ) : (
              <>
                <p className="text-[13px] text-pretty">{t('editor.bibliography.move.none')}</p>
                <DialogFooter>
                  <Button type="button" onClick={() => onClose(false)}>
                    {t('common.close')}
                  </Button>
                </DialogFooter>
              </>
            )}
          </>
        )}

        {done && (
          <>
            <div className="flex flex-col gap-2 text-[13px]">
              <p role="status" className="flex items-start gap-2.5">
                <CircleCheckIcon aria-hidden strokeWidth={STROKE} className="mt-0.5 size-4 shrink-0 text-success" />
                <span className="text-pretty">
                  {t('editor.bibliography.move.done', { count: done.moved })}
                  {done.left > 0 && <> {t('editor.bibliography.move.left', { count: done.left })}</>}
                </span>
              </p>
              {done.problem && (
                <p role="alert" className="flex items-start gap-2.5 text-error">
                  <TriangleAlertIcon aria-hidden strokeWidth={STROKE} className="mt-0.5 size-4 shrink-0" />
                  <span className="text-pretty">{done.problem}</span>
                </p>
              )}
              {done.edited.length > 0 && <p className="pl-[26px] text-pretty text-muted-foreground">{t('editor.bibliography.move.save', { files: done.edited.join(', ') })}</p>}
            </div>
            <DialogFooter>
              <Button type="button" autoFocus onClick={() => onClose(done.moved > 0)}>
                {t('common.close')}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The entries that cannot move, counted by reason. */
function StayingNote({ staying }: { staying: MovePlan['staying'] }) {
  const { t } = useTranslation();
  const reasons = Object.values(STAY_REASON)
    .map((reason) => ({ reason, count: staying.filter((s) => s.reason === reason).length }))
    .filter((r) => r.count > 0);
  return (
    <div className="border border-border bg-surface px-3 py-2 text-[12px]">
      <p className="font-medium">{t('editor.bibliography.move.staying', { count: staying.length })}</p>
      <ul className="mt-1 list-disc pl-5 text-pretty text-muted-foreground">
        {reasons.map(({ reason, count }) => (
          <li key={reason}>{t(STAY_KEY[reason], { count })}</li>
        ))}
      </ul>
    </div>
  );
}
