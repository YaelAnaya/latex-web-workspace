import { MinusIcon, PlusIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

/** Number field with square − / + steppers; the value is announced as it changes. */
export function Stepper({ id, label, value, min, max, unit, onChange }: { id: string; label: string; value: number; min: number; max: number; unit?: string; onChange: (v: number) => void }) {
  const { t } = useTranslation();
  const btn =
    'grid size-8 place-items-center border border-input text-muted-foreground outline-none transition-transform duration-100 ease-out hover:bg-muted hover:text-foreground focus-visible:border-ring active:scale-[0.96] disabled:pointer-events-none disabled:opacity-40';
  return (
    <div role="group" aria-label={label} className="flex shrink-0 items-center">
      <button type="button" aria-label={t('views.config.decrease')} disabled={value <= min} onClick={() => onChange(value - 1)} className={btn}>
        <MinusIcon aria-hidden className="size-3.5" />
      </button>
      <output id={id} aria-live="polite" className="flex h-8 w-16 items-center justify-center border-y border-input text-[13px] whitespace-nowrap tabular-nums">
        {value}
        {unit && <span className="text-muted-foreground">&nbsp;{unit}</span>}
      </output>
      <button type="button" aria-label={t('views.config.increase')} disabled={value >= max} onClick={() => onChange(value + 1)} className={btn}>
        <PlusIcon aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
