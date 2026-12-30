import { describe, expect, it, vi } from 'vitest';
import { LINK_ERROR, LinkError, parseLink, resolveLink, resolveLinks, splitLinks, suggestKey, tidyBibtex } from './link-resolver';

const doi = (value: string) => ({ kind: 'doi', doi: value });
const error = (code: string) => ({ kind: 'error', code });

describe('parseLink', () => {
  it.each([
    ['10.1109/CVPR.2016.90', '10.1109/CVPR.2016.90'],
    ['doi:10.1109/CVPR.2016.90', '10.1109/CVPR.2016.90'],
    ['https://doi.org/10.1109/CVPR.2016.90', '10.1109/CVPR.2016.90'],
    ['http://dx.doi.org/10.1016/j.neunet.2014.09.003.', '10.1016/j.neunet.2014.09.003'],
    ['https://link.springer.com/article/10.1007/s11263-015-0816-y', '10.1007/s11263-015-0816-y'],
    ['https://dl.acm.org/doi/10.1145/3065386', '10.1145/3065386'],
    ['https://dl.acm.org/doi/pdf/10.1145/3065386', '10.1145/3065386'],
    ['https://onlinelibrary.wiley.com/doi/full/10.1002/anie.201400001', '10.1002/anie.201400001'],
    ['https://onlinelibrary.wiley.com/doi/10.1002/anie.201400001/full', '10.1002/anie.201400001'],
    ['https://journals.aps.org/prl/abstract/10.1103/PhysRevLett.116.061102', '10.1103/PhysRevLett.116.061102'],
    ['https://www.tandfonline.com/doi/abs/10.1080/01621459.2017.1285773?journalCode=uasa20', '10.1080/01621459.2017.1285773'],
    ['https://doi.org/10.1002%2Fanie.201400001', '10.1002/anie.201400001'],
    ['https://www.scopus.com/inward/record.uri?partnerID=x&doi=10.1109%2FCVPR.2016.90', '10.1109/CVPR.2016.90'],
    ['doi.org/10.1145/3065386', '10.1145/3065386'],
    ['https://arxiv.org/abs/1706.03762', '10.48550/arXiv.1706.03762'],
    ['https://arxiv.org/pdf/1706.03762v7', '10.48550/arXiv.1706.03762'],
    ['https://arxiv.org/abs/hep-th/9901001', '10.48550/arXiv.hep-th/9901001'],
    ['arXiv:1706.03762v5', '10.48550/arXiv.1706.03762'],
    ['https://www.nature.com/articles/s41586-021-03819-2', '10.1038/s41586-021-03819-2'],
    ['https://www.nature.com/articles/nature14539.pdf', '10.1038/nature14539'],
  ])('finds the DOI of %s', (input, expected) => {
    expect(parseLink(input)).toEqual(doi(expected));
  });

  it('reads the Elsevier article id of a ScienceDirect link', () => {
    expect(parseLink('https://www.sciencedirect.com/science/article/pii/S0893608014002135?via%3Dihub')).toEqual({ kind: 'pii', pii: 'S0893608014002135' });
    expect(parseLink('https://linkinghub.elsevier.com/retrieve/pii/s0893608014002135')).toEqual({ kind: 'pii', pii: 'S0893608014002135' });
  });

  it('names the sites whose links carry no DOI', () => {
    expect(parseLink('https://ieeexplore.ieee.org/document/7780459')).toEqual(error(LINK_ERROR.BLOCKED_IEEE));
    expect(parseLink('https://ieeexplore.ieee.org/abstract/document/7780459/')).toEqual(error(LINK_ERROR.BLOCKED_IEEE));
    expect(parseLink('https://www.scopus.com/record/display.uri?eid=2-s2.0-84986274465&origin=resultslist')).toEqual(error(LINK_ERROR.BLOCKED_SCOPUS));
  });

  it('rejects text with nothing to look up', () => {
    for (const input of ['', '   ', 'hola', 'https://example.com/paper', 'javascript:alert(1)', 'file:///etc/passwd']) expect(parseLink(input)).toEqual(error(LINK_ERROR.UNKNOWN));
  });
});

describe('splitLinks', () => {
  it('splits on whitespace and drops repeats', () => {
    expect(splitLinks(' 10.1234/a\n10.1235/b  10.1234/a\t')).toEqual(['10.1234/a', '10.1235/b']);
  });
});

const CROSSREF = ' @inproceedings{He_2016, title={Deep Residual Learning for Image Recognition}, url={http://dx.doi.org/10.1109/CVPR.2016.90}, DOI={10.1109/cvpr.2016.90}, booktitle={2016 IEEE Conference on Computer Vision & Pattern Recognition (CVPR)}, publisher={IEEE}, author={He, Kaiming and Zhang, Xiangyu}, year={2016}, month=June, pages={770–778} }\n';

describe('tidyBibtex', () => {
  it('gives a readable key, lowercase names, a month macro, -- in pages and escapes &', () => {
    expect(tidyBibtex(CROSSREF)).toBe(
      [
        '@inproceedings{he2016deep,',
        '  title = {Deep Residual Learning for Image Recognition},',
        '  url = {http://dx.doi.org/10.1109/CVPR.2016.90},',
        '  doi = {10.1109/cvpr.2016.90},',
        '  booktitle = {2016 IEEE Conference on Computer Vision \\& Pattern Recognition (CVPR)},',
        '  publisher = {IEEE},',
        '  author = {He, Kaiming and Zhang, Xiangyu},',
        '  year = {2016},',
        '  month = jun,',
        '  pages = {770--778},',
        '}',
        '',
      ].join('\n'),
    );
  });

  it('cleans markup in titles, keeps addresses verbatim and adds a missing DOI', () => {
    const out = tidyBibtex('@article{x, title={The <i>H</i><sub>2</sub> &amp; 50% rule}, url={https://a.b/c_d?e=1&f=2%20}, author={José Ñandú}, year=2020}', '10.1234/x');
    expect(out).toContain('@article{nandu2020h2,');
    expect(out).toContain('  title = {The H2 \\& 50\\% rule},');
    expect(out).toContain('  url = {https://a.b/c_d?e=1&f=2%20},');
    expect(out).toContain('  doi = {10.1234/x},');
  });

  it('does not double-escape and replaces a key that is an address', () => {
    const out = tidyBibtex('@misc{https://doi.org/10.48550/arxiv.1706.03762,\n  title = {Attention Is All You Need},\n  author = {Vaswani, Ashish},\n  publisher = {R\\&D},\n  year = {2017}\n}');
    expect(out).toContain('@misc{vaswani2017attention,');
    expect(out).toContain('  publisher = {R\\&D},');
  });

  it('returns text that is not exactly one well-formed entry untouched', () => {
    expect(tidyBibtex('not bibtex')).toBe('not bibtex\n');
    expect(tidyBibtex('@a{k, t={1}}\n@b{j, t={2}}')).toBe('@a{k, t={1}}\n@b{j, t={2}}\n');
  });
});

describe('suggestKey', () => {
  const fields = (o: Record<string, string>) => Object.entries(o).map(([name, plain]) => ({ name, plain }));
  it('handles "First Last", missing parts and stop words', () => {
    expect(suggestKey(fields({ author: 'Donald E. Knuth', title: 'The TeXbook', year: '1984' }))).toBe('knuth1984texbook');
    expect(suggestKey(fields({ title: 'On the Electrodynamics of Moving Bodies' }))).toBe('electrodynamics');
    expect(suggestKey(fields({ editor: 'García Márquez, G.', date: '2001-05-01' }))).toBe('garciamarquez2001');
    expect(suggestKey(fields({ note: 'x' }))).toBe('');
  });
});

const text = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'application/x-bibtex' } });

describe('resolveLink', () => {
  it('asks Crossref for a DOI, with no custom headers or credentials', async () => {
    const fetcher = vi.fn(async (..._args: Parameters<typeof fetch>) => text(CROSSREF));
    const out = await resolveLink('https://doi.org/10.1109/CVPR.2016.90', { fetcher });
    expect(out).toContain('@inproceedings{he2016deep,');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://api.crossref.org/works/10.1109/CVPR.2016.90/transform/application/x-bibtex');
    expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
    expect(init).not.toHaveProperty('headers');
  });

  it('falls back to DataCite when Crossref does not know the DOI, and asks DataCite first for arXiv', async () => {
    const seen: string[] = [];
    const fetcher = vi.fn(async (url: RequestInfo | URL) => {
      seen.push(new URL(String(url)).hostname);
      return String(url).includes('crossref') ? text('Resource not found.', 404) : text('@misc{k, title={Zenodo thing}, author={Doe, J}, year={2020}}');
    });
    expect(await resolveLink('10.9999/zzz', { fetcher })).toContain('@misc{doe2020zenodo,');
    expect(seen).toEqual(['api.crossref.org', 'api.datacite.org']);
    seen.length = 0;
    await resolveLink('https://arxiv.org/abs/1706.03762', { fetcher });
    expect(seen).toEqual(['api.datacite.org']);
  });

  it('maps a ScienceDirect article id to its DOI through Crossref', async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL) =>
      String(url).includes('filter=alternative-id') ? new Response(JSON.stringify({ message: { items: [{ DOI: '10.1016/j.neunet.2014.09.003' }] } })) : text('@article{S, title={Deep learning in neural networks}, author={Schmidhuber, Jürgen}, year={2015}}'),
    );
    expect(await resolveLink('https://www.sciencedirect.com/science/article/pii/S0893608014002135', { fetcher })).toContain('@article{schmidhuber2015deep,');
    expect(fetcher.mock.calls.map((c) => String(c[0]))).toEqual([
      'https://api.crossref.org/works?filter=alternative-id:S0893608014002135&rows=1&select=DOI',
      'https://api.crossref.org/works/10.1016/j.neunet.2014.09.003/transform/application/x-bibtex',
    ]);
  });

  it('reports not found, service and network failures, and makes no request for a blocked site', async () => {
    const code = (p: Promise<unknown>) => p.then(() => 'resolved', (e: unknown) => (e instanceof LinkError ? e.code : 'other'));
    expect(await code(resolveLink('10.1234/x', { fetcher: async () => text('', 404) }))).toBe(LINK_ERROR.NOT_FOUND);
    expect(await code(resolveLink('10.1234/x', { fetcher: async () => text('', 503) }))).toBe(LINK_ERROR.SERVICE);
    expect(await code(resolveLink('10.1234/x', { fetcher: async () => text('<html>', 200) }))).toBe(LINK_ERROR.NOT_FOUND);
    expect(
      await code(
        resolveLink('10.1234/x', {
          fetcher: async () => {
            throw new TypeError('Failed to fetch');
          },
        }),
      ),
    ).toBe(LINK_ERROR.NETWORK);
    const fetcher = vi.fn();
    expect(await code(resolveLink('https://ieeexplore.ieee.org/document/7780459', { fetcher }))).toBe(LINK_ERROR.BLOCKED_IEEE);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('resolveLinks', () => {
  it('keeps what worked and lists what did not', async () => {
    const fetcher = async (url: RequestInfo | URL) => (String(url).includes('10.1234/ok') ? text('@article{k, title={Fine}, author={Roe, R}, year={1999}}') : text('', 404));
    const result = await resolveLinks('10.1234/ok https://www.scopus.com/record/display.uri?eid=1\n10.1234/missing', { fetcher });
    expect(result.entries).toHaveLength(1);
    expect(result.failures).toEqual([
      { input: 'https://www.scopus.com/record/display.uri?eid=1', code: LINK_ERROR.BLOCKED_SCOPUS },
      { input: '10.1234/missing', code: LINK_ERROR.NOT_FOUND },
    ]);
  });
});
