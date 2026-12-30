import { useId } from 'react';
import { cn } from '@/lib/utils';

interface SegmentedControlProps<T extends string> {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}

/** Radio group drawn as one control; options keep their width whether or not they are selected. */
export function SegmentedControl<T extends string>({ label, value, options, onChange }: SegmentedControlProps<T>) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className="flex h-7 shrink-0 items-stretch bg-muted p-0.5">
      {options.map((option) => (
        <label
          key={option.value}
          className={cn(
            'relative flex cursor-pointer items-center px-2 text-[12px] font-medium whitespace-nowrap text-muted-foreground transition-colors duration-150 hover:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-ring max-sm:px-1.5',
            option.value === value && 'bg-background text-foreground shadow-sm dark:bg-input',
          )}
        >
          <input type="radio" name={name} className="sr-only" checked={option.value === value} onChange={() => onChange(option.value)} />
          {option.label}
        </label>
      ))}
    </div>
  );
}
