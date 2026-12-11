import type { Position } from '@/lib/api-contract';

/**
 * Back/forward navigation history (Alt+Left / Alt+Right, UX brief §5).
 * Jumps (definition, references, outline, problems) push the location the
 * user leaves; going back pushes the current location onto the forward stack.
 */

export interface HistoryLocation {
  path: string;
  position: Position;
}

const same = (a: HistoryLocation, b: HistoryLocation) =>
  a.path === b.path && a.position.line === b.position.line && a.position.character === b.position.character;

export class LocationHistory {
  private back: HistoryLocation[] = [];
  private forward: HistoryLocation[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly limit: number;
  private snapshot = { canGoBack: false, canGoForward: false };

  constructor(limit = 50) {
    this.limit = limit;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  private emit(): void {
    const next = { canGoBack: this.back.length > 0, canGoForward: this.forward.length > 0 };
    if (next.canGoBack !== this.snapshot.canGoBack || next.canGoForward !== this.snapshot.canGoForward) {
      this.snapshot = next;
      for (const listener of [...this.listeners]) listener();
    }
  }

  /** Records `from` before a jump; clears the forward stack. */
  push(from: HistoryLocation): void {
    const top = this.back[this.back.length - 1];
    if (!top || !same(top, from)) {
      this.back.push(from);
      if (this.back.length > this.limit) this.back.shift();
    }
    this.forward = [];
    this.emit();
  }

  /** Returns the location to go to, given where the user is now. */
  goBack(current: HistoryLocation | null): HistoryLocation | null {
    let target = this.back.pop();
    while (target && current && same(target, current)) target = this.back.pop();
    if (!target) {
      this.emit();
      return null;
    }
    if (current) this.forward.push(current);
    this.emit();
    return target;
  }

  goForward(current: HistoryLocation | null): HistoryLocation | null {
    let target = this.forward.pop();
    while (target && current && same(target, current)) target = this.forward.pop();
    if (!target) {
      this.emit();
      return null;
    }
    if (current) this.back.push(current);
    this.emit();
    return target;
  }

  /** Drops entries of a deleted file and re-keys renamed ones. */
  rename(from: string, to: string | null): void {
    const map = (list: HistoryLocation[]) =>
      list.flatMap((loc) => (loc.path === from || loc.path.startsWith(`${from}/`) ? (to === null ? [] : [{ ...loc, path: to + loc.path.slice(from.length) }]) : [loc]));
    this.back = map(this.back);
    this.forward = map(this.forward);
    this.emit();
  }

  clear(): void {
    this.back = [];
    this.forward = [];
    this.emit();
  }
}
