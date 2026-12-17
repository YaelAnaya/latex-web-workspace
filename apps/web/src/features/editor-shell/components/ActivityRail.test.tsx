import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ActivityRail } from '@/features/editor-shell/components/ActivityRail';
import { ACTIVITIES } from '@/stores/layout-store';

const renderRail = (count: number) =>
  render(
    <TooltipProvider>
      <ActivityRail sidebarOpen onSelect={() => undefined} badges={{ [ACTIVITIES.PROPOSALS]: count }} />
    </TooltipProvider>,
  );

describe('ActivityRail proposals badge', () => {
  it('shows the pending count and names it for assistive tech', () => {
    renderRail(3);
    expect(screen.getByTestId('activity-badge-proposals')).toHaveTextContent('3');
    expect(screen.getByRole('button', { name: 'Propuestas del agente, 3 propuestas pendientes' })).toBeInTheDocument();
  });

  it('hides the badge when nothing is pending and caps large counts', () => {
    const { unmount } = renderRail(0);
    expect(screen.queryByTestId('activity-badge-proposals')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Propuestas del agente' })).toBeInTheDocument();
    unmount();
    renderRail(120);
    expect(screen.getByTestId('activity-badge-proposals')).toHaveTextContent('99+');
  });
});
