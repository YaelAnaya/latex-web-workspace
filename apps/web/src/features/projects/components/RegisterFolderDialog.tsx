import { useInfiniteQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowUpIcon, CheckIcon, ChevronRightIcon, FolderIcon, FolderOpenIcon, HomeIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ErrorState, LoadingState } from '@/components/app/QueryState';
import { useErrorMessage } from '@/lib/use-error-message';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { parentPath } from '@/lib/paths';
import { cn } from '@/lib/utils';
import { directoriesQueryOptions, useCreateProject } from '../api';

/**
 * Server-side folder picker limited to the mounted projects root
 * (`GET /api/v1/projects-root/directories`). Never a native file dialog.
 */
export function RegisterFolderDialog({ trigger }: { trigger?: React.ReactNode } = {}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button variant="outline">
            <FolderOpenIcon data-icon="inline-start" />
            {t('projects.openFolder')}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">{open && <FolderPicker onDone={() => setOpen(false)} />}</DialogContent>
    </Dialog>
  );
}

function FolderPicker({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const [parent, setParent] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const directories = useInfiniteQuery(directoriesQueryOptions(parent));
  const register = useCreateProject();
  const items = directories.data?.pages.flatMap((p) => p.items) ?? [];
  const crumbs = parent ? parent.split('/') : [];

  const enter = (path: string) => {
    setParent(path);
    setSelected(null);
  };

  const submit = () => {
    if (!selected) return;
    register.mutate(
      { rootRelativePath: selected },
      {
        onSuccess: (project) => {
          onDone();
          void navigate({ to: '/projects/$projectId', params: { projectId: project.id } });
        },
      },
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{t('projects.register.title')}</DialogTitle>
        <DialogDescription>{t('projects.register.description')}</DialogDescription>
      </DialogHeader>

      <nav aria-label={t('projects.path')} className="flex flex-wrap items-center gap-1 text-[12px]">
        <Button variant="ghost" size="xs" onClick={() => enter('')} aria-current={parent === '' ? 'location' : undefined}>
          <HomeIcon data-icon="inline-start" />
          {t('projects.register.root')}
        </Button>
        {crumbs.map((crumb, i) => {
          const path = crumbs.slice(0, i + 1).join('/');
          return (
            <span key={path} className="flex items-center gap-1">
              <ChevronRightIcon aria-hidden className="size-3 text-muted-foreground" />
              <Button variant="ghost" size="xs" className="font-mono" onClick={() => enter(path)} aria-current={path === parent ? 'location' : undefined}>
                {crumb}
              </Button>
            </span>
          );
        })}
        <Button variant="ghost" size="xs" className="ml-auto" disabled={!parent} onClick={() => enter(parentPath(parent))}>
          <ArrowUpIcon data-icon="inline-start" />
          {t('projects.register.up')}
        </Button>
      </nav>

      <div className="h-72 overflow-auto rounded-md border border-border">
        {directories.isPending ? (
          <LoadingState />
        ) : directories.isError ? (
          <ErrorState title={t('projects.register.loadError')} error={directories.error} onRetry={() => void directories.refetch()} className="m-2 border-0" />
        ) : items.length === 0 ? (
          <p className="p-6 text-center text-muted-foreground">{t('projects.register.emptyDir')}</p>
        ) : (
          <ul role="listbox" aria-label={t('projects.register.title')} className="flex flex-col p-1">
            {items.map((dir) => {
              const isSelected = selected === dir.relativePath;
              const registered = !!dir.projectId;
              return (
                <li key={dir.relativePath} role="option" aria-selected={isSelected} aria-disabled={registered || undefined} className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={registered}
                    onClick={() => setSelected(dir.relativePath)}
                    onDoubleClick={() => enter(dir.relativePath)}
                    className={cn(
                      'flex min-w-0 flex-1 items-center gap-2 rounded-sm px-2 py-1.5 text-left outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60',
                      isSelected && 'bg-muted font-medium',
                    )}
                  >
                    {isSelected ? <CheckIcon aria-hidden className="size-4 text-primary" /> : <FolderIcon aria-hidden className="size-4 text-muted-foreground" />}
                    <span className="truncate font-mono text-[13px]">{dir.name}</span>
                    {registered && <span className="ml-auto text-[12px] text-muted-foreground">{t('projects.register.registered')}</span>}
                  </button>
                  {!registered && (
                    <Button variant="ghost" size="icon-xs" aria-label={`${t('common.open')} ${dir.name}`} onClick={() => enter(dir.relativePath)}>
                      <ChevronRightIcon />
                    </Button>
                  )}
                </li>
              );
            })}
            {directories.hasNextPage && (
              <li className="p-1">
                <Button variant="ghost" size="sm" className="w-full" disabled={directories.isFetchingNextPage} onClick={() => void directories.fetchNextPage()}>
                  {t('projects.register.loadMore')}
                </Button>
              </li>
            )}
          </ul>
        )}
      </div>

      <p className="text-[12px] text-muted-foreground">{t('projects.register.importHint')}</p>
      {register.error && (
        <p role="alert" className="text-[13px] text-error">
          {errorMessage(register.error)}
        </p>
      )}

      <DialogFooter className="items-center">
        <span className="mr-auto truncate font-mono text-[12px] text-muted-foreground" aria-live="polite">
          {selected ? t('projects.register.selected', { path: selected }) : null}
        </span>
        <DialogClose asChild>
          <Button variant="outline" type="button">
            {t('common.cancel')}
          </Button>
        </DialogClose>
        <Button onClick={submit} disabled={!selected || register.isPending}>
          {register.isPending && <Spinner data-icon="inline-start" />}
          {t('projects.register.select')}
        </Button>
      </DialogFooter>
    </div>
  );
}
