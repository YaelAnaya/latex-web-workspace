import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState } from '@/components/app/QueryState';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import type { GitDiff } from '@/lib/api-contract';
import { useGitDiff } from '../api';
import { DIFF_LINE, diffStats, parseUnifiedDiff, type DiffFile, type DiffHunk, type DiffLine } from '../lib/diff';

export interface DiffTarget {
  path: string;
  staged: boolean;
}

/** Read-only diff of one file in a dialog (the sidebar is too narrow for side-by-side reading). */
export function DiffDialog({ projectId, target, onClose }: { projectId: string; target: DiffTarget | null; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-4xl">
        {target && (
          <>
            <DialogHeader>
              <DialogTitle className="font-mono text-[13px] break-all">{t('workspace.git.diff.title', { path: target.path })}</DialogTitle>
              <DialogDescription className="text-[12px]">{t(target.staged ? 'workspace.git.diff.staged' : 'workspace.git.diff.unstaged')}</DialogDescription>
            </DialogHeader>
            <DiffBody projectId={projectId} target={target} />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function DiffBody({ projectId, target }: { projectId: string; target: DiffTarget }) {
  const { t } = useTranslation();
  const diff = useGitDiff(projectId, target.path, target.staged);
  if (diff.isError) return <ErrorState title={t('workspace.git.diff.loadError')} error={diff.error} onRetry={() => void diff.refetch()} />;
  if (!diff.data) return <LoadingState />;
  return <DiffContent diff={diff.data} />;
}

export type DiffContentInput = Pick<GitDiff, 'text' | 'binary' | 'truncated' | 'untracked' | 'path'>;

/** Renders a `GitDiff` payload: notices, then one block per file with hunks and numbered lines. */
export function DiffContent({ diff }: { diff: DiffContentInput }) {
  const { t } = useTranslation();
  const files = parseUnifiedDiff(diff.text);
  const binary = diff.binary || files.some((f) => f.binary);
  const hasHunks = files.some((f) => f.hunks.length > 0);
  const stats = diffStats(files);
  return (
    <div className="flex min-h-0 flex-col gap-2">
      {diff.untracked && <p className="text-[12px] text-muted-foreground">{t('workspace.git.diff.untracked')}</p>}
      {diff.truncated && (
        <p role="status" className="rounded-md border border-border px-2 py-1 text-[12px] text-warning">
          {t('workspace.git.diff.truncated')}
        </p>
      )}
      {binary ? (
        <p className="rounded-md border border-border p-3 text-[13px] text-muted-foreground">{t('workspace.git.diff.binary')}</p>
      ) : !hasHunks ? (
        <p className="rounded-md border border-border p-3 text-[13px] text-muted-foreground">{t('workspace.git.diff.empty')}</p>
      ) : (
        <>
          <p className="text-[12px] text-muted-foreground tabular-nums">{t('workspace.git.diff.stats', { additions: stats.additions, deletions: stats.deletions })}</p>
          <div
            role="region"
            aria-label={t('workspace.git.diff.content', { path: diff.path })}
            tabIndex={0}
            className="min-h-0 overflow-auto rounded-md border border-border font-mono text-[12px] leading-5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <div className="min-w-max">
              {files.map((file, index) => (
                <DiffFileBlock key={`${file.oldPath ?? ''}>${file.newPath ?? ''}#${index}`} file={file} showName={files.length > 1} />
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function DiffFileBlock({ file, showName }: { file: DiffFile; showName: boolean }) {
  const name = file.newPath ?? file.oldPath;
  return (
    <div>
      {showName && name && <div className="bg-muted px-2 py-1 font-semibold text-foreground">{name}</div>}
      {file.hunks.length > 0 && file.headerLines.length > 0 && (
        <div className="px-2 py-0.5 text-muted-foreground">
          {file.headerLines
            .filter((line) => !line.startsWith('diff --git'))
            .map((line, i) => (
              <div key={i} className="whitespace-pre">
                {line}
              </div>
            ))}
        </div>
      )}
      {file.hunks.map((hunk, i) => (
        <HunkBlock key={`${hunk.header}#${i}`} hunk={hunk} />
      ))}
    </div>
  );
}

function HunkBlock({ hunk }: { hunk: DiffHunk }) {
  return (
    <div>
      <div className="bg-muted px-2 text-muted-foreground whitespace-pre" data-testid="diff-hunk-header">
        {hunk.header}
      </div>
      {hunk.lines.map((line, i) => (
        <DiffLineRow key={i} line={line} />
      ))}
    </div>
  );
}

const MARKER: Record<DiffLine['type'], string> = {
  [DIFF_LINE.ADD]: '+',
  [DIFF_LINE.DEL]: '-',
  [DIFF_LINE.CONTEXT]: ' ',
  [DIFF_LINE.NO_EOL]: '',
};

function DiffLineRow({ line }: { line: DiffLine }) {
  return (
    <div
      data-line={line.type}
      className={cn('flex', line.type === DIFF_LINE.ADD && 'bg-success/10', line.type === DIFF_LINE.DEL && 'bg-error/10', line.type === DIFF_LINE.NO_EOL && 'text-muted-foreground italic')}
    >
      <span aria-hidden className="w-10 shrink-0 pr-2 text-right text-muted-foreground tabular-nums select-none">
        {line.oldNo ?? ''}
      </span>
      <span aria-hidden className="w-10 shrink-0 pr-2 text-right text-muted-foreground tabular-nums select-none">
        {line.newNo ?? ''}
      </span>
      <span className={cn('w-4 shrink-0 text-center select-none', line.type === DIFF_LINE.ADD && 'text-success', line.type === DIFF_LINE.DEL && 'text-error')}>{MARKER[line.type]}</span>
      <span className="pr-2 whitespace-pre">{line.text}</span>
    </div>
  );
}
