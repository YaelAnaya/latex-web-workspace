import { afterEach, describe, expect, it, vi } from 'vitest';
import { bookmarkletHref } from './bookmarklet';
import { parseLink } from './link-resolver';

/** Runs the bookmark as the browser would on the current (jsdom) page and returns the address it opens. */
function click(): string {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const href = bookmarkletHref('http://127.0.0.1:8080');
  expect(href.startsWith('javascript:')).toBe(true);
  expect(href).not.toContain('\n');
  new Function(href.slice('javascript:'.length))();
  expect(open).toHaveBeenCalledTimes(1);
  return String(open.mock.calls[0]![0]);
}
const added = (address: string) => new URL(address).searchParams.get('add');

afterEach(() => {
  vi.restoreAllMocks();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  delete (window as { xplGlobal?: unknown }).xplGlobal;
  delete (document.body as { innerText?: string }).innerText;
});

describe('Add to Pliego bookmark', () => {
  it('sends the citation_doi meta of the page to /library?add=', () => {
    document.head.innerHTML = '<meta name="citation_doi" content="10.1109/CVPR.2016.90">';
    const address = click();
    expect(address).toBe('http://127.0.0.1:8080/library?add=10.1109%2FCVPR.2016.90');
    expect(parseLink(added(address)!)).toEqual({ kind: 'doi', doi: '10.1109/CVPR.2016.90' });
  });

  it('reads the DOI from IEEE Xplore page data', () => {
    (window as { xplGlobal?: unknown }).xplGlobal = { document: { metadata: { doi: '10.1109/TPAMI.2016.2577031' } } };
    expect(added(click())).toBe('10.1109/TPAMI.2016.2577031');
  });

  it('falls back to Dublin Core, then to the first DOI in the page text', () => {
    document.head.innerHTML = '<meta name="DC.Identifier" content="doi:10.1000/dc.1">';
    expect(added(click())).toBe('10.1000/dc.1');
    vi.restoreAllMocks();
    document.head.innerHTML = '';
    // jsdom has no innerText: stand in for the rendered text of a Scopus record.
    Object.defineProperty(document.body, 'innerText', { configurable: true, value: 'Document details\nDOI 10.1016/j.neunet.2014.09.003 Publisher: Elsevier' });
    expect(added(click())).toBe('10.1016/j.neunet.2014.09.003');
  });

  it('sends the page address when it finds no DOI', () => {
    expect(added(click())).toBe(window.location.href);
  });
});
