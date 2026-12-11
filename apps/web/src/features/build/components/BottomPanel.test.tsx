import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { BottomPanel } from './BottomPanel';

vi.mock('../use-problems', () => ({
  useProblems: () => ({ problems: [], buildStale: false, buildError: null }),
}));
vi.mock('./BuildLogPanel', () => ({ BuildLogPanel: () => null }));

describe('BottomPanel', () => {
  it('is a named region landmark (aria-label is not allowed on a role-less div)', () => {
    render(
      <TooltipProvider>
        <BottomPanel projectId="p" build={null} dirtyPaths={[]} notify={() => {}} />
      </TooltipProvider>,
    );
    const region = screen.getByRole('region', { name: 'Panel inferior' });
    expect(region).toContainElement(screen.getByRole('tablist'));
  });
});
