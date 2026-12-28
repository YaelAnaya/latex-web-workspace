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
import { useSpaces } from '@/features/spaces/api';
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
  /** Preselected space (the open space page); the user can still change it. */
  spaceId?: string;
}

export function CreateProjectDialog({ trigger, onCreated, spaceId, open: controlledOpen, onOpenChange }: CreateProjectDialogProps = {}) {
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
        {open && <CreateProjectForm onDone={() => setOpen(false)} onCreated={onCreated} initialSpaceId={spaceId ?? null} />}
      </DialogContent>
    </Dialog>
  );
}

const NO_SPACE = 'none';

function CreateProjectForm({ onDone, onCreated, initialSpaceId }: { onDone: () => void; onCreated?: CreateProjectDialogProps['onCreated']; initialSpaceId: string | null }) {
  const { t } = useTranslation();
  const spaces = useSpaces().data ?? [];
  const [spaceId, setSpaceId] = useState<string | null>(initialSpaceId);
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
      // Created and placed in its space in one request (ADR-0007).
      { displayName: name.trim(), rootRelativePath: effectivePath.trim(), template: 'minimal', spaceId },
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
        {spaces.length > 0 && (
          <Field>
            <FieldLabel htmlFor="project-space">{t('projects.create.space')}</FieldLabel>
            <Select value={spaceId ?? NO_SPACE} onValueChange={(v) => setSpaceId(v === NO_SPACE ? null : v)}>
              <SelectTrigger id="project-space" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_SPACE}>{t('views.tabs.unfiled')}</SelectItem>
                {spaces.map((w) => (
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
