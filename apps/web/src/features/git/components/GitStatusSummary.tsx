import { GitBranchIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useGitEvents, useGitStatus } from '../api';
import { branchLabel } from '../lib/status';

/** Git segment of the status bar: branch (or short HEAD + detached) with the number of changed files. */
export function GitStatusSummary({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  useGitEvents(projectId);
  const status = useGitStatus(projectId);
  const data = status.data;

  let text = t('workspace.git.statusBar.unavailable');
  let title: string | undefined;
  if (data) {
    if (!data.repository) {
      text = t('workspace.git.statusBar.none');
    } else {
      const label = branchLabel(data);
      const count = (data.staged?.length ?? 0) + (data.unstaged?.length ?? 0) + (data.untracked?.length ?? 0) + (data.conflicted?.length ?? 0);
      if (label.kind === 'detached') {
        text = t('workspace.git.statusBar.detached', { id: label.name ?? 'HEAD' });
      } else {
        const branch = label.name ?? t('workspace.git.noBranch');
        text = count > 0 ? t('workspace.git.statusBar.branchChanges', { branch, count }) : t('workspace.git.statusBar.branch', { branch });
      }
      if (count > 0) title = t('workspace.git.statusBar.changes', { count });
    }
  }
  return (
    <span className="flex items-center gap-1" title={title}>
      <GitBranchIcon aria-hidden className="size-3.5" />
      {text}
    </span>
  );
}
