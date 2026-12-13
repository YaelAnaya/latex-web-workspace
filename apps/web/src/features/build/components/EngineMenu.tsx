import { ChevronDownIcon, CpuIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useUpdateProjectSettings } from '@/features/projects/api';
import { ENGINES, type Engine, type Project } from '@/lib/api-contract';
import { useErrorMessage } from '@/lib/use-error-message';
import { compilerOptionClass } from '@/features/workspace/toolbar-styles';


/** Compiler engine picker (pdfLaTeX / XeLaTeX / LuaLaTeX); saved in the project settings. */
export function EngineMenu({ project, onError }: { project: Project; onError: (message: string) => void }) {
  const { t } = useTranslation();
  const errorMessage = useErrorMessage();
  const update = useUpdateProjectSettings(project.id);
  const current: Engine = update.isPending ? (update.variables?.engine ?? project.settings.engine) : project.settings.engine;
  const label = t(`workspace.status.engine.${current}`);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={compilerOptionClass}>
        <CpuIcon aria-hidden strokeWidth={1.5} className="size-4 text-muted-foreground" />
        <span className="text-muted-foreground">{t('workspace.toolbar.engine')}</span>
        {label}
        <ChevronDownIcon aria-hidden strokeWidth={1.5} className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        <DropdownMenuLabel>{t('workspace.toolbar.engine')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={current}
          onValueChange={(engine) =>
            engine !== current && update.mutate({ engine: engine as Engine }, { onError: (error) => onError(errorMessage(error)) })
          }
        >
          {Object.values(ENGINES).map((engine) => (
            <DropdownMenuRadioItem key={engine} value={engine}>
              {t(`workspace.status.engine.${engine}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
