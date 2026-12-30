import { useEffect, useEffectEvent, useImperativeHandle, useRef, type Ref } from 'react';
import type { MathfieldElement } from 'mathlive';
import type { MathLiveModule } from '../lib/load-mathlive';

export interface MathInputHandle {
  /** Replaces the content without firing `input` (the caller owns the state). */
  setLatex: (latex: string) => void;
  /** Inserts at the caret; `#0` is the selection, `#?` a placeholder. */
  insert: (latex: string) => void;
  focus: () => void;
  /** Commands (or error codes) MathLive could not parse in the current content. */
  unsupportedCommands: () => string[];
}

interface MathInputProps {
  mathlive: MathLiveModule;
  initialLatex: string;
  label: string;
  readOnly?: boolean;
  /** Focus the field once it is mounted (unless the user is already typing in another text control). */
  autoFocus?: boolean;
  /** Fired for edits made by the user in the field (not for `setLatex`). */
  onUserInput?: (latex: string, unsupported: string[]) => void;
  /** Fired once the field exists, with the commands MathLive could not parse in `initialLatex`. */
  onReady?: (unsupported: string[]) => void;
  ref?: Ref<MathInputHandle>;
  className?: string;
}

function unsupportedOf(field: MathfieldElement): string[] {
  const names = new Set<string>();
  for (const error of field.errors) {
    names.add(error.arg ?? error.code);
  }
  return [...names];
}

/** The user already moved into a text control of their own (so a late-loading field must not steal the caret). */
function isTypingElsewhere(field: MathfieldElement): boolean {
  const active = document.activeElement;
  if (!active || active === field) return false;
  if (active instanceof HTMLTextAreaElement) return true;
  return active instanceof HTMLInputElement && !['radio', 'checkbox', 'button', 'submit', 'range'].includes(active.type);
}

/**
 * Thin wrapper over the `<math-field>` custom element, created imperatively
 * so no JSX intrinsic typing is needed. The built-in menu, popovers and
 * virtual keyboard are off: the dialog provides its own palette, which stays
 * inside the focus trap (the stock keyboard mounts on <body>, outside it).
 */
export function MathInput({ mathlive, initialLatex, label, readOnly = false, autoFocus = false, onUserInput, onReady, ref, className }: MathInputProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<MathfieldElement | null>(null);
  const emitReady = useEffectEvent((unsupported: string[]) => onReady?.(unsupported));
  const emitInput = useEffectEvent((latex: string, unsupported: string[]) => onUserInput?.(latex, unsupported));

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const field = new mathlive.MathfieldElement();
    field.readOnly = readOnly;
    field.setAttribute('aria-label', label);
    field.style.width = '100%';
    field.style.fontSize = readOnly ? '1.25rem' : '1.5rem';
    field.addEventListener('input', () => emitInput(field.getValue('latex'), unsupportedOf(field)));
    // MathLive throws ("Mathfield not mounted") from the `menuItems` setter (and ignores the other
    // option setters) until the element is connected, so attach first and configure afterwards.
    host.appendChild(field);
    field.mathVirtualKeyboardPolicy = 'manual';
    field.popoverPolicy = 'off';
    field.environmentPopoverPolicy = 'off';
    field.menuItems = [];
    field.value = initialLatex;
    if (autoFocus && !readOnly && !isTypingElsewhere(field)) {
      // MathLive takes the focus 60 ms later and gives up if the active element changed meanwhile. When the
      // control that led here is gone, the dialog's focus trap does change it: settle on the dialog first.
      if (document.activeElement === document.body) host.closest<HTMLElement>('[role="dialog"]')?.focus();
      field.focus();
    }
    fieldRef.current = field;
    emitReady(unsupportedOf(field));
    return () => {
      field.remove();
      fieldRef.current = null;
    };
    // The field is created once per mount; later changes go through the imperative handle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mathlive]);

  useImperativeHandle(ref, () => ({
    setLatex: (latex) => fieldRef.current?.setValue(latex, { silenceNotifications: true }),
    insert: (latex) => {
      const field = fieldRef.current;
      if (!field) return;
      field.focus();
      field.insert(latex, { format: 'latex', focus: true, feedback: false });
      // MathLive may or may not emit `input` for programmatic insertion; state updates are idempotent.
      field.dispatchEvent(new Event('input'));
    },
    focus: () => fieldRef.current?.focus(),
    unsupportedCommands: () => (fieldRef.current ? unsupportedOf(fieldRef.current) : []),
  }));

  return <div ref={hostRef} className={className} />;
}
