import { TEXLAB, type TexlabStatus } from '@/features/editor-shell/status';
import { LSP_CONNECTION, type LspClientSnapshot } from './lsp-client';
import { LSP_STATES } from './lsp-protocol';

/** Status-bar state for TexLab from the LSP client snapshot (null = no client). */
export function texlabStatus(lsp: LspClientSnapshot | null, trusted: boolean): TexlabStatus {
  if (!trusted) return TEXLAB.UNTRUSTED;
  if (!lsp) return TEXLAB.UNAVAILABLE;
  if (lsp.connection === LSP_CONNECTION.CLOSED) return lsp.closeCode === 4403 || lsp.errorCode === 'PROJECT_NOT_TRUSTED' ? TEXLAB.UNTRUSTED : TEXLAB.UNAVAILABLE;
  if (lsp.connection === LSP_CONNECTION.RECONNECTING) return lsp.server === null ? TEXLAB.UNAVAILABLE : TEXLAB.RECONNECTING;
  if (lsp.connection !== LSP_CONNECTION.OPEN) return TEXLAB.STARTING;
  switch (lsp.server) {
    case LSP_STATES.READY:
      return TEXLAB.READY;
    case LSP_STATES.RESTARTING:
      return TEXLAB.RESTARTING;
    case LSP_STATES.STOPPED:
    case LSP_STATES.DISABLED:
      return TEXLAB.UNAVAILABLE;
    default:
      return TEXLAB.STARTING;
  }
}

/** Whether LSP-backed panels (outline) can expect results. */
export function lspUsable(status: TexlabStatus): boolean {
  return status !== TEXLAB.UNAVAILABLE && status !== TEXLAB.UNTRUSTED;
}
