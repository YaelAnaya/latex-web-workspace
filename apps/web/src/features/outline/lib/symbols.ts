import type { LspSymbol } from '@/features/editor/lib/lsp-adapter';

/** Innermost symbol whose range contains the 0-based `line`. */
export function symbolAtLine(symbols: readonly LspSymbol[], line: number): LspSymbol | null {
  for (const symbol of symbols) {
    if (line >= symbol.range.start.line && line <= symbol.range.end.line) return symbolAtLine(symbol.children, line) ?? symbol;
  }
  return null;
}
