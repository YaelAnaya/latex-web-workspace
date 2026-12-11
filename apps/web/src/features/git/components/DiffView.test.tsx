import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DiffContent } from './DiffView';

const diff = (text: string, extra: Partial<Parameters<typeof DiffContent>[0]['diff']> = {}) => ({
  path: 'main.tex',
  text,
  binary: false,
  truncated: false,
  untracked: false,
  ...extra,
});

const TEXT = ['--- a/main.tex', '+++ b/main.tex', '@@ -1,2 +1,2 @@', ' keep', '-old', '+new', '@@ -10 +10 @@', '-x', '+y', ''].join('\n');

describe('DiffContent', () => {
  it('renders hunk headers and added/removed lines with their numbers', () => {
    const { container } = render(<DiffContent diff={diff(TEXT)} />);
    expect(screen.getAllByTestId('diff-hunk-header')).toHaveLength(2);
    const added = container.querySelectorAll('[data-line="add"]');
    const removed = container.querySelectorAll('[data-line="del"]');
    expect(added).toHaveLength(2);
    expect(removed).toHaveLength(2);
    expect(within(added[1] as HTMLElement).getByText('y')).toBeInTheDocument();
    expect(added[1]!.textContent).toContain('10');
  });

  it('shows the binary marker instead of a diff', () => {
    render(<DiffContent diff={diff('', { binary: true })} />);
    expect(screen.getByText(/sin diferencias de texto/)).toBeInTheDocument();
  });

  it('shows a truncated notice', () => {
    render(<DiffContent diff={diff(TEXT, { truncated: true })} />);
    expect(screen.getByRole('status')).toHaveTextContent(/demasiado grande/);
  });

  it('shows an empty message when there is nothing to display', () => {
    render(<DiffContent diff={diff('')} />);
    expect(screen.getByText(/No hay diferencias de texto/)).toBeInTheDocument();
  });
});
