import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  GREEK,
  MATRICES,
  OPERATORS,
  PALETTE_GROUP,
  RELATIONS,
  STRUCTURES,
  type PaletteGroupId,
  type StructureItem,
  type SymbolItem,
} from '../lib/palette';

interface SymbolPaletteProps {
  onInsert: (latex: string) => void;
  disabled?: boolean;
}

const GROUP_ORDER: readonly PaletteGroupId[] = [
  PALETTE_GROUP.STRUCTURES,
  PALETTE_GROUP.MATRICES,
  PALETTE_GROUP.GREEK,
  PALETTE_GROUP.RELATIONS,
  PALETTE_GROUP.OPERATORS,
];

const BUTTON_CLASS = 'h-8 min-w-9 px-2 font-mono text-[13px]';

/** Categorised insert buttons. They never take focus from a pointer press, so the caret stays in the field. */
export function SymbolPalette({ onInsert, disabled = false }: SymbolPaletteProps) {
  const { t } = useTranslation();

  const symbolButtons = (items: readonly SymbolItem[]) =>
    items.map((item) => (
      <Button
        key={item.latex}
        type="button"
        variant="outline"
        size="sm"
        className={BUTTON_CLASS}
        aria-label={item.latex.replace(/#[0?]/g, '')}
        title={item.latex.replace(/#[0?]/g, '')}
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onInsert(item.latex)}
      >
        {item.glyph}
      </Button>
    ));

  const structureButtons = (items: readonly StructureItem[]) =>
    items.map((item) => (
      <Button
        key={item.id}
        type="button"
        variant="outline"
        size="sm"
        className={BUTTON_CLASS}
        aria-label={t(`builders.equation.palette.items.${item.id}`)}
        title={t(`builders.equation.palette.items.${item.id}`)}
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onInsert(item.latex)}
      >
        {item.glyph}
      </Button>
    ));

  const content: Record<PaletteGroupId, React.ReactNode> = {
    [PALETTE_GROUP.STRUCTURES]: structureButtons(STRUCTURES),
    [PALETTE_GROUP.MATRICES]: structureButtons(MATRICES),
    [PALETTE_GROUP.GREEK]: symbolButtons(GREEK),
    [PALETTE_GROUP.RELATIONS]: symbolButtons(RELATIONS),
    [PALETTE_GROUP.OPERATORS]: symbolButtons(OPERATORS),
  };

  return (
    <Tabs defaultValue={PALETTE_GROUP.STRUCTURES}>
      <TabsList aria-label={t('builders.equation.palette.label')} className="h-auto flex-wrap justify-start">
        {GROUP_ORDER.map((group) => (
          <TabsTrigger key={group} value={group}>
            {t(`builders.equation.palette.groups.${group}`)}
          </TabsTrigger>
        ))}
      </TabsList>
      {GROUP_ORDER.map((group) => (
        <TabsContent key={group} value={group} className="flex max-h-24 flex-wrap gap-1 overflow-y-auto p-0.5">
          {content[group]}
        </TabsContent>
      ))}
    </Tabs>
  );
}
