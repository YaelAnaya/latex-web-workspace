import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { SegmentedControl } from '../../components/SegmentedControl';
import { GREEK, MATRICES, OPERATORS, PALETTE_GROUP, RELATIONS, STRUCTURES } from '../lib/palette';
import { drawHoles } from '../lib/templates';
import { Formula } from './Formula';

interface SymbolPickerProps {
  onInsert: (latex: string) => void;
  disabled: boolean;
  /** Control at the end of the category row. */
  trailing: ReactNode;
}

const GROUPS = [PALETTE_GROUP.STRUCTURES, PALETTE_GROUP.GREEK, PALETTE_GROUP.RELATIONS, PALETTE_GROUP.OPERATORS] as const;
type Group = (typeof GROUPS)[number];

const SYMBOLS = { greek: GREEK, relations: RELATIONS, operators: OPERATORS } as const;
const BUTTON = 'grid h-12 min-w-0 place-items-center overflow-hidden text-[15px] hover:bg-muted disabled:pointer-events-none disabled:opacity-40';

/** One category at a time in a box of constant height. Pointer presses never take the caret from the field. */
export function SymbolPicker({ onInsert, disabled, trailing }: SymbolPickerProps) {
  const { t } = useTranslation();
  const [group, setGroup] = useState<Group>(PALETTE_GROUP.STRUCTURES);
  const items =
    group === PALETTE_GROUP.STRUCTURES
      ? [...STRUCTURES, ...MATRICES].map((item, index) => ({ latex: item.latex, name: t(`builders.equation.palette.items.${item.id}`), content: <Formula latex={drawHoles(item.latex)} className={index < STRUCTURES.length ? 'text-[11px]' : 'text-[8px]'} /> }))
      : SYMBOLS[group].map((item) => ({ latex: item.latex, name: item.latex.replace(/#[0?]/g, ''), content: item.glyph }));

  return (
    <div className="h-[9.75rem] shrink-0 border-t p-3">
      <div className="flex items-center justify-between gap-2">
        <SegmentedControl
          label={t('builders.equation.palette.label')}
          value={group}
          options={GROUPS.map((value) => ({ value, label: t(`builders.equation.palette.groups.${value}`) }))}
          onChange={setGroup}
        />
        {trailing}
      </div>
      <div key={group} className="builder-scroll mt-2 grid h-24 auto-rows-[3rem] grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))]">
        {items.map((item) => (
          <button key={item.latex} type="button" aria-label={item.name} title={item.name} disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => onInsert(item.latex)} className={BUTTON}>
            {item.content}
          </button>
        ))}
      </div>
    </div>
  );
}
