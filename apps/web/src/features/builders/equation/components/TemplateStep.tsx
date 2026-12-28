import { useTranslation } from 'react-i18next';
import { TEMPLATES, drawHoles } from '../lib/templates';
import { Formula } from './Formula';

export function TemplateStep({ onPick }: { onPick: (latex: string) => void }) {
  const { t } = useTranslation();
  return (
    <div className="builder-scroll grid min-h-0 flex-1 auto-rows-[minmax(6.5rem,1fr)] grid-cols-2 gap-2 p-4 sm:grid-cols-3">
      {TEMPLATES.map(({ id, latex }, index) => (
        <button key={id} type="button" autoFocus={index === 0} onClick={() => onPick(latex)} className="flex min-w-0 flex-col border hover:border-primary hover:bg-muted/50">
          <span className="grid min-h-0 w-full flex-1 place-items-center overflow-hidden text-base">{latex && <Formula display latex={drawHoles(latex)} />}</span>
          <span className="h-7 w-full truncate px-2 text-[13px] text-muted-foreground">{t(`builders.equation.templates.${id}`)}</span>
        </button>
      ))}
    </div>
  );
}
