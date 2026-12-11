import { describe, expect, it } from 'vitest';
import { LocationHistory, type HistoryLocation } from './location-history';

const at = (path: string, line: number, character = 0): HistoryLocation => ({ path, position: { line, character } });

describe('LocationHistory', () => {
  it('goes back and forward across jumps', () => {
    const history = new LocationHistory();
    history.push(at('main.tex', 10)); // jump main:10 → ch1:0
    history.push(at('ch1.tex', 0)); // jump ch1:0 → refs.bib:5
    expect(history.getSnapshot()).toEqual({ canGoBack: true, canGoForward: false });

    expect(history.goBack(at('refs.bib', 5))).toEqual(at('ch1.tex', 0));
    expect(history.goBack(at('ch1.tex', 0))).toEqual(at('main.tex', 10));
    expect(history.goBack(at('main.tex', 10))).toBeNull();
    expect(history.getSnapshot()).toEqual({ canGoBack: false, canGoForward: true });

    expect(history.goForward(at('main.tex', 10))).toEqual(at('ch1.tex', 0));
    expect(history.goForward(at('ch1.tex', 0))).toEqual(at('refs.bib', 5));
    expect(history.goForward(at('refs.bib', 5))).toBeNull();
  });

  it('clears the forward stack on a new jump and skips duplicates', () => {
    const history = new LocationHistory();
    history.push(at('a.tex', 1));
    history.push(at('a.tex', 1));
    expect(history.goBack(at('b.tex', 2))).toEqual(at('a.tex', 1));
    history.push(at('a.tex', 1));
    expect(history.getSnapshot().canGoForward).toBe(false);
    // Going back to where we already are skips that entry.
    history.push(at('c.tex', 3));
    expect(history.goBack(at('c.tex', 3))).toEqual(at('a.tex', 1));
  });

  it('is bounded and follows renames/deletes', () => {
    const history = new LocationHistory(3);
    for (let i = 0; i < 5; i++) history.push(at('dir/f.tex', i));
    history.rename('dir', 'moved');
    expect(history.goBack(null)).toEqual(at('moved/f.tex', 4));
    history.rename('moved/f.tex', null);
    expect(history.goBack(null)).toBeNull();
  });
});
