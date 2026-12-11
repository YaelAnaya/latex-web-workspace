import { useTranslation } from 'react-i18next';
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@/components/ui/dropdown-menu';
import { useUpdateProjectSettings } from '@/features/projects/api';
import type { Project } from '@/lib/api-contract';
import { useErrorMessage } from '@/lib/use-error-message';
import { useTexFiles } from '../api';

/**
 * Items of the toolbar root selector: `.tex` files of the project as radio
 * items; choosing one PATCHes `settings.rootTex`. Rendered inside the
 * toolbar's DropdownMenuContent (lists files only while the menu is open).
 */
export function RootTexMenuItems({ project, onError }: { project: Project; onError: (message: string) => void }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const files = useTexFiles(project.id);
  const update = useUpdateProjectSettings(project.id);
  const current = update.isPending ? (update.variables?.rootTex ?? project.settings.rootTex) : project.settings.rootTex;

  if (files.isPending) {
    return (
      <DropdownMenuGroup>
        <DropdownMenuItem disabled>{t('build.toolbar.rootLoading')}</DropdownMenuItem>
      </DropdownMenuGroup>
    );
  }
  if (files.isError) {
    return (
      <DropdownMenuGroup>
        <DropdownMenuItem disabled>{errorMessage(files.error)}</DropdownMenuItem>
      </DropdownMenuGroup>
    );
  }
  if (files.data.length === 0) {
    return (
      <DropdownMenuGroup>
        <DropdownMenuItem disabled>{t('build.toolbar.rootNone')}</DropdownMenuItem>
      </DropdownMenuGroup>
    );
  }
  return (
    <DropdownMenuRadioGroup
      value={current ?? ''}
      onValueChange={(rootTex) => {
        if (rootTex === project.settings.rootTex) return;
        update.mutate({ rootTex }, { onError: (error) => onError(errorMessage(error)) });
      }}
    >
      {files.data.map((path) => (
        <DropdownMenuRadioItem key={path} value={path} className="font-mono text-[12px]">
          <span className="truncate">{path}</span>
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}
