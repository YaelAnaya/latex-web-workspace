import { useNavigate } from '@tanstack/react-router';
import { PlusIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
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
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useWorkspaces } from '@/features/workspaces/api';
import { Spinner } from '@/components/ui/spinner';
import type { Project } from '@/lib/api-contract';
import { isValidRelativePath, slugify } from '@/lib/paths';
import { useCreateProject } from '../api';

export interface CreateProjectDialogProps {
  /** Custom trigger (e.g. the "+ New project" table row); defaults to the primary button; `null` = none (controlled). */
  trigger?: React.ReactNode;
  /** Controlled mode (command menu, N P). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Runs after creation and before navigating. */
  onCreated?: (project: Project) => unknown;
  /** Preselected workspace (the open workspace page); the user can still change it. */
  workspaceId?: string;
}

export function CreateProjectDialog({ trigger, onCreated, workspaceId, open: controlledOpen, onOpenChange }: CreateProjectDialogProps = {}) {
  const { t } = useTranslation();
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = onOpenChange ?? setLocalOpen;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger !== null && (
        <DialogTrigger asChild>
          {trigger ?? (
            <Button>
              <PlusIcon data-icon="inline-start" />
              {t('projects.newProject')}
            </Button>
          )}
        </DialogTrigger>
      )}
      <DialogContent>
        {/* Remount on open so the form starts clean (key-based reset). */}
        {open && <CreateProjectForm onDone={() => setOpen(false)} onCreated={onCreated} initialWorkspaceId={workspaceId ?? null} />}
      </DialogContent>
    </Dialog>
  );
}

const NO_WORKSPACE = 'none';

function CreateProjectForm({ onDone, onCreated, initialWorkspaceId }: { onDone: () => void; onCreated?: CreateProjectDialogProps['onCreated']; initialWorkspaceId: string | null }) {
  const { t } = useTranslation();
  const workspaces = useWorkspaces().data ?? [];
  const [workspaceId, setWorkspaceId] = useState<string | null>(initialWorkspaceId);
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const create = useCreateProject();
  const [name, setName] = useState('');
  const [path, setPath] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const effectivePath = path ?? slugify(name);
  const nameError = submitted && !name.trim() ? t('projects.create.required') : null;
  const pathError = submitted && !isValidRelativePath(effectivePath) ? t('projects.create.invalidPath') : null;

  const onSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (!name.trim() || !isValidRelativePath(effectivePath)) return;
    create.mutate(
      // Created and placed in its workspace in one request (ADR-0007).
      { displayName: name.trim(), rootRelativePath: effectivePath.trim(), template: 'minimal', workspaceId },
      {
        onSuccess: async (project) => {
          try {
            await onCreated?.(project);
          } finally {
            onDone();
            void navigate({ to: '/projects/$projectId', params: { projectId: project.id } });
          }
        },
      },
    );
  };

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>{t('projects.create.title')}</DialogTitle>
        <DialogDescription>{t('projects.create.description')}</DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Field data-invalid={nameError ? true : undefined}>
          <FieldLabel htmlFor="project-name">{t('projects.create.name')}</FieldLabel>
          <Input
            id="project-name"
            autoFocus
            value={name}
            placeholder={t('projects.create.namePlaceholder')}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={nameError ? true : undefined}
          />
          {nameError && <FieldError>{nameError}</FieldError>}
        </Field>
        <Field data-invalid={pathError ? true : undefined}>
          <FieldLabel htmlFor="project-path">{t('projects.create.path')}</FieldLabel>
          <Input
            id="project-path"
            value={effectivePath}
            placeholder={t('projects.create.pathPlaceholder')}
            onChange={(e) => setPath(e.target.value)}
            aria-invalid={pathError ? true : undefined}
            aria-describedby="project-path-hint"
            className="font-mono"
            spellCheck={false}
          />
          <FieldDescription id="project-path-hint">{t('projects.create.pathHint')}</FieldDescription>
          {pathError && <FieldError>{pathError}</FieldError>}
        </Field>
        {workspaces.length > 0 && (
          <Field>
            <FieldLabel htmlFor="project-workspace">{t('projects.create.workspace')}</FieldLabel>
            <Select value={workspaceId ?? NO_WORKSPACE} onValueChange={(v) => setWorkspaceId(v === NO_WORKSPACE ? null : v)}>
              <SelectTrigger id="project-workspace" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_WORKSPACE}>{t('views.tabs.unfiled')}</SelectItem>
                {workspaces.map((w) => (
                  <SelectItem key={w.id} value={w.id}>
                    {w.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
      </FieldGroup>
      {create.error && (
        <p role="alert" className="text-[13px] text-error">
          {errorMessage(create.error)}
        </p>
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" type="button">
            {t('common.cancel')}
          </Button>
        </DialogClose>
        <Button type="submit" disabled={create.isPending}>
          {create.isPending && <Spinner data-icon="inline-start" />}
          {t('projects.create.submit')}
        </Button>
      </DialogFooter>
    </form>
  );
}
