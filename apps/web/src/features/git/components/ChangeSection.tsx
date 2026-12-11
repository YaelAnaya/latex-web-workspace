import { CircleDotIcon, MinusIcon, PlusIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from '@/components/app/IconButton';
import { cn } from '@/lib/utils';
import { GIT_SECTION, kindLetter, unstagePathsFor, type GitRow, type GitRowGroup } from '../lib/status';
import { SectionShell } from './SectionShell';

export interface ChangeSectionProps {
  group: GitRowGroup;
  /** Stage/unstage controls are disabled (operation in progress, conflicts, or a request in flight). */
  actionsDisabled: boolean;
  onOpenDiff: (row: GitRow) => void;
  onStage: (paths: string[]) => void;
  onUnstage: (paths: string[]) => void;
}

const LETTER_TONE: Record<string, string> = {
  A: 'text-success',
  U: 'text-success',
  M: 'text-warning',
  D: 'text-error',
  '!': 'text-error',
  R: 'text-primary',
  C: 'text-primary',
  T: 'text-muted-foreground',
};

export function ChangeSection({ group, actionsDisabled, onOpenDiff, onStage, onUnstage }: ChangeSectionProps) {
  const { t } = useTranslation();
  if (group.count === 0) return null;
  const title = t(`workspace.git.section.${group.section}`);
  const staged = group.section === GIT_SECTION.STAGED;
  const bulk =
    group.section === GIT_SECTION.CONFLICTED ? null : staged ? (
      <IconButton
        label={t('workspace.git.unstageAll')}
        size="icon-xs"
        disabled={actionsDisabled}
        onClick={() => onUnstage(group.rows.flatMap(unstagePathsFor))}
      >
        <MinusIcon />
      </IconButton>
    ) : (
      <IconButton
        label={t('workspace.git.stageAll', { section: title })}
        size="icon-xs"
        disabled={actionsDisabled}
        onClick={() => onStage(group.rows.map((r) => r.path))}
      >
        <PlusIcon />
      </IconButton>
    );

  return (
    <SectionShell title={title} count={group.count} actions={bulk}>
      <ul aria-label={title}>
        {group.rows.map((row) => (
          <FileRow key={row.key} row={row} actionsDisabled={actionsDisabled} onOpenDiff={onOpenDiff} onStage={onStage} onUnstage={onUnstage} />
        ))}
      </ul>
    </SectionShell>
  );
}

interface FileRowProps extends Omit<ChangeSectionProps, 'group'> {
  row: GitRow;
}

export function FileRow({ row, actionsDisabled, onOpenDiff, onStage, onUnstage }: FileRowProps) {
  const { t } = useTranslation();
  const letter = kindLetter(row.section, row.kind);
  const kindLabel = row.section === GIT_SECTION.CONFLICTED ? t(`workspace.git.conflictKind.${row.kind}` as 'workspace.git.conflictKind.bothModified') : t(`workspace.git.kind.${row.kind}` as 'workspace.git.kind.modified');
  const isStaged = row.section === GIT_SECTION.STAGED;
  return (
    <li className="group flex items-center pr-2 hover:bg-muted focus-within:bg-muted">
      <button
        type="button"
        title={row.path}
        onClick={() => onOpenDiff(row)}
        className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pr-1 pl-6 text-left text-[13px] outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <span className="min-w-0 truncate">
          <span className="text-muted-foreground">{row.dir}</span>
          <span>{row.name}</span>
        </span>
        {row.origPath && <span className="min-w-0 shrink truncate text-[12px] text-muted-foreground">{t('workspace.git.renamedFrom', { path: row.origPath })}</span>}
        {row.dirty && (
          <>
            <CircleDotIcon aria-hidden className="size-3 shrink-0 text-warning" />
            <span className="sr-only">{t('workspace.git.unsaved')}</span>
          </>
        )}
        <span aria-hidden className={cn('ml-auto w-4 shrink-0 text-center font-mono text-[12px] font-semibold', LETTER_TONE[letter] ?? 'text-muted-foreground')}>
          {letter}
        </span>
        <span className="sr-only">{kindLabel}</span>
        {row.origPath && <span className="sr-only">{t('workspace.git.renamedFrom', { path: row.origPath })}</span>}
      </button>
      {row.section !== GIT_SECTION.CONFLICTED && (
        <span className="flex shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
          {isStaged ? (
            <IconButton label={t('workspace.git.unstage', { path: row.path })} size="icon-xs" disabled={actionsDisabled} onClick={() => onUnstage(unstagePathsFor(row))}>
              <MinusIcon />
            </IconButton>
          ) : (
            <IconButton label={t('workspace.git.stage', { path: row.path })} size="icon-xs" disabled={actionsDisabled} onClick={() => onStage([row.path])}>
              <PlusIcon />
            </IconButton>
          )}
        </span>
      )}
    </li>
  );
}
