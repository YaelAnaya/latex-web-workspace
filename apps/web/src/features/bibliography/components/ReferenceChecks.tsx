import { ChevronDownIcon, ChevronRightIcon, ListChecksIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ReferenceCheck } from '../lib/checks';

/** Findings of the rules over the bibliography (R6-02). It says that no AI judged them. */
export function ReferenceChecks({ checks }: { checks: readonly ReferenceCheck[] }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  if (checks.length === 0) return null;
  const list = new Intl.ListFormat(i18n.language, { type: 'conjunction' });
  const text = (c: ReferenceCheck) => {
    if (c.kind === 'missing') return t('editor.bibliography.checks.missing');
    if (c.kind === 'same-work') return t(`editor.bibliography.checks.sameWork.${c.by}`, { other: c.other });
    return t('editor.bibliography.checks.incomplete', { fields: list.format(c.fields) });
  };
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <section className="shrink-0 border-b border-border px-3 py-1">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-1 text-left text-[12px] text-warning outline-none focus-visible:underline">
        <Chevron aria-hidden strokeWidth={1.5} className="size-3.5" />
        <ListChecksIcon aria-hidden strokeWidth={1.5} className="size-3.5" />
        {t('editor.bibliography.checks.title', { count: checks.length })}
      </button>
      {open && (
        <div id={id} className="max-h-48 overflow-y-auto pt-1">
          <p className="text-[11px] text-pretty text-muted-foreground">{t('editor.bibliography.checks.byRules')}</p>
          <ul>
            {checks.map((c) => (
              <li key={`${c.kind}:${c.key}`} className="py-0.5 text-[12px] text-pretty">
                <span className="font-mono text-[11px]">{c.key}</span> {text(c)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
