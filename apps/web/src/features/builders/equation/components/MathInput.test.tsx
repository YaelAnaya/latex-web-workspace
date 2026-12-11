import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MathLiveModule } from '../lib/load-mathlive';
import { MathInput } from './MathInput';

/** Mimics the real <math-field>: option setters throw / are ignored until the element is connected. */
class FakeMathfield extends HTMLElement {
  value = '';
  readOnly = false;
  mathVirtualKeyboardPolicy = '';
  popoverPolicy = '';
  environmentPopoverPolicy = '';
  errors: never[] = [];
  connectedCallback() {
    this.tabIndex = 0;
  }
  set menuItems(_items: unknown[]) {
    if (!this.isConnected) throw new Error('Mathfield not mounted');
  }
  getValue = () => this.value;
  setValue = (latex: string) => {
    this.value = latex;
  };
}
customElements.define('fake-math-field', FakeMathfield);

const mathlive = { MathfieldElement: FakeMathfield } as unknown as MathLiveModule;

describe('MathInput', () => {
  it('configures the field only after it is attached (MathLive throws "Mathfield not mounted" otherwise)', () => {
    const { container } = render(<MathInput mathlive={mathlive} initialLatex="x^2" label="Formula" />);
    const field = container.firstElementChild?.firstElementChild as FakeMathfield;
    expect(field).toBeTruthy();
    expect(field.isConnected).toBe(true);
    expect(field.value).toBe('x^2');
    expect(field.mathVirtualKeyboardPolicy).toBe('manual');
    expect(field.getAttribute('aria-label')).toBe('Formula');
  });

  it('focuses the field on mount only when asked and the user is not typing elsewhere', () => {
    const { container, unmount } = render(<MathInput mathlive={mathlive} initialLatex="" label="Formula" />);
    const plain = container.querySelector('fake-math-field') as FakeMathfield;
    expect(document.activeElement).not.toBe(plain);
    unmount();

    const radio = document.createElement('input');
    radio.type = 'radio';
    document.body.appendChild(radio);
    radio.focus();
    const first = render(<MathInput mathlive={mathlive} initialLatex="" label="Formula" autoFocus />);
    expect(document.activeElement).toBe(first.container.querySelector('fake-math-field'));
    first.unmount();

    const area = document.createElement('textarea');
    document.body.appendChild(area);
    area.focus();
    const second = render(<MathInput mathlive={mathlive} initialLatex="" label="Formula" autoFocus />);
    expect(document.activeElement).toBe(area);
    second.unmount();
    radio.remove();
    area.remove();
  });
});
