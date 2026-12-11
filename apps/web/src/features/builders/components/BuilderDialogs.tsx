import { EquationDialog } from '../equation/components/EquationDialog';
import { TableDialog } from '../table/components/TableDialog';
import { BUILDER_KIND } from '../lib/builder-session';
import type { BuildersController } from '../use-builders';

/** Renders the dialog for the active builder request (keyed by request id so each open starts fresh). */
export function BuilderDialogs({ controller }: { controller: BuildersController }) {
  const { request } = controller;
  if (!request) return null;
  return request.kind === BUILDER_KIND.EQUATION ? (
    <EquationDialog key={request.id} request={request} controller={controller} />
  ) : (
    <TableDialog key={request.id} request={request} controller={controller} />
  );
}
