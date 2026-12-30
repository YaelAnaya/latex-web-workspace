/**
 * Generated perf fixtures (nothing binary is committed). All generators are deterministic
 * (seeded PRNG) and write into a directory the caller owns, normally a unique folder of the
 * isolated projects root.
 *
 *  - longTex:      a single compilable `main.tex` of exactly N lines (default 5,000)      — NFR-01
 *  - manyFiles:    a nested 1,000-file project (chapters, figures, data)                 — NFR-02
 *  - flatFiles:    1,000 files directly in the project root (explorer worst case)         — NFR-02
 *  - bigPdf:       a 100-page document embedding ~200 KB of incompressible image per page,
 *                  so pdfLaTeX produces a ~20 MB PDF                                      — NFR-03
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/** mulberry32: small, fast, deterministic. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS =
  'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat duis aute irure in reprehenderit voluptate velit esse cillum fugiat nulla pariatur excepteur sint occaecat cupidatat non proident sunt culpa qui officia deserunt mollit anim id est laborum'.split(
    ' ',
  );

function sentence(rand: () => number, words = 9 + Math.floor(rand() * 6)): string {
  const out: string[] = [];
  for (let i = 0; i < words; i++) out.push(WORDS[Math.floor(rand() * WORDS.length)]!);
  const s = out.join(' ');
  return `${s[0]!.toUpperCase()}${s.slice(1)}.`;
}

const PREAMBLE = [
  '\\documentclass[11pt]{article}',
  '\\usepackage[T1]{fontenc}',
  '\\usepackage[utf8]{inputenc}',
  '\\usepackage{amsmath,amssymb}',
  '\\usepackage{graphicx}',
  '\\usepackage{hyperref}',
  '\\title{Performance fixture}',
  '\\author{latexws perf}',
  '\\date{}',
  '\\begin{document}',
  '\\maketitle',
  '\\tableofcontents',
];

/**
 * Body of a realistic LaTeX document: sections/subsections with labels, one sentence per line
 * (as many authors write), displayed equations, itemize lists and cross references.
 * Returns exactly `lines` lines including preamble and `\end{document}`.
 */
export function longTexSource(lines = 5000, seed = 1): string {
  const rand = prng(seed);
  const out = [...PREAMBLE];
  const end = ['\\end{document}', ''];
  const target = lines - end.length + 1; // `end` ends with '' (the final newline)
  let section = 0;
  let sectionStart = 0;
  let equation = 0;
  while (out.length < target) {
    const left = target - out.length;
    const r = rand();
    if ((section === 0 || out.length - sectionStart >= 120) && left >= 2) {
      section += 1;
      sectionStart = out.length;
      out.push(`\\section{Section ${section}}\\label{sec:s${section}}`, '');
    } else if (r < 0.06 && left >= 5) {
      equation += 1;
      out.push('\\begin{equation}', `  \\label{eq:e${equation}} f_{${equation}}(x) = \\sum_{k=0}^{n} \\frac{x^k}{k!} + \\int_0^1 t^{${equation % 7}}\\,dt`, '\\end{equation}', `See Equation~\\eqref{eq:e${equation}} and Section~\\ref{sec:s${section}}.`, '');
    } else if (r < 0.1 && left >= 6) {
      out.push('\\begin{itemize}', `  \\item ${sentence(rand, 6)}`, `  \\item ${sentence(rand, 6)}`, `  \\item ${sentence(rand, 6)}`, '\\end{itemize}', '');
    } else if (r < 0.13 && left >= 2) {
      out.push(`\\subsection{Topic ${out.length}}`, '');
    } else {
      out.push(sentence(rand));
    }
  }
  while (out.length < target) out.push('');
  out.push(...end);
  // `lines` lines of text: the trailing '' is the final newline.
  return out.join('\n');
}

export function writeLongTex(dir: string, lines = 5000): { file: string; lineCount: number } {
  fs.mkdirSync(dir, { recursive: true });
  const text = longTexSource(lines);
  fs.writeFileSync(path.join(dir, 'main.tex'), text);
  return { file: 'main.tex', lineCount: text.split('\n').length - 1 };
}

/* ----------------------------- PNG (noise) ----------------------------- */

/** RGB, 8-bit, non-interlaced PNG of seeded noise: incompressible, so its size is ~w*h*3 bytes. */
export function noisePng(width: number, height: number, seed: number): Buffer {
  const rand = prng(seed);
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < width * 3; x++) raw[row + 1 + x] = Math.floor(rand() * 256);
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 1 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 4×4 PNG for "many assets" trees. */
const TINY_PNG = noisePng(4, 4, 42);

/* ----------------------------- 1,000-file projects ----------------------------- */

export interface TreeFixture {
  files: number;
  rootEntries: number;
}

/**
 * Nested project with exactly `total` files: `main.tex`, `refs.bib`, `README.md`,
 * `chapters/chNN/secNN.tex` (20 × 20 = 400 sources, each chapter has an `index.tex`),
 * `figures/figNNN.png` (tiny PNGs) and `data/tableNNN.csv` filling up to `total`.
 */
export function writeManyFiles(dir: string, total = 1000): TreeFixture {
  const rand = prng(7);
  fs.mkdirSync(dir, { recursive: true });
  let files = 0;
  const write = (rel: string, data: string | Buffer) => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, data);
    files += 1;
  };
  const chapters = 20;
  const sections = 19; // + index.tex = 20 files per chapter
  const inputs: string[] = [];
  for (let c = 1; c <= chapters; c++) {
    const ch = `ch${String(c).padStart(2, '0')}`;
    const secs: string[] = [];
    for (let s = 1; s <= sections; s++) {
      const name = `sec${String(s).padStart(2, '0')}`;
      write(`chapters/${ch}/${name}.tex`, `\\subsection{${ch} ${name}}\\label{sec:${ch}-${name}}\n${sentence(rand)}\n${sentence(rand)}\n`);
      secs.push(`\\input{chapters/${ch}/${name}}`);
    }
    write(`chapters/${ch}/index.tex`, `\\section{Chapter ${c}}\\label{chap:${ch}}\n${secs.join('\n')}\n`);
    inputs.push(`\\input{chapters/${ch}/index}`);
  }
  write('refs.bib', '@article{knuth1984,\n  author = {Donald E. Knuth},\n  title = {Literate Programming},\n  journal = {The Computer Journal},\n  year = {1984}\n}\n');
  write('README.md', '# Generated 1,000-file perf fixture\n');
  const figures = 400;
  for (let f = 1; f <= figures; f++) write(`figures/fig${String(f).padStart(3, '0')}.png`, TINY_PNG);
  // main.tex is the last one counted.
  let d = 0;
  while (files < total - 1) {
    d += 1;
    write(`data/table${String(d).padStart(3, '0')}.csv`, `a,b,c\n${d},${d * 2},${d * 3}\n`);
  }
  write('main.tex', [...PREAMBLE, ...inputs, '\\end{document}', ''].join('\n'));
  return { files, rootEntries: 6 /* chapters/ data/ figures/ main.tex README.md refs.bib */ };
}

/** `total` files directly in the root: `main.tex` plus `partNNNN.tex` (explorer worst case). */
export function writeFlatFiles(dir: string, total = 1000): TreeFixture {
  fs.mkdirSync(dir, { recursive: true });
  const parts: string[] = [];
  for (let i = 1; i < total; i++) {
    const name = `part${String(i).padStart(4, '0')}`;
    fs.writeFileSync(path.join(dir, `${name}.tex`), `% part ${i}\nText of part ${i}.\n`);
    parts.push(`\\input{${name}}`);
  }
  fs.writeFileSync(path.join(dir, 'main.tex'), [...PREAMBLE, ...parts, '\\end{document}', ''].join('\n'));
  return { files: total, rootEntries: total };
}

/* ----------------------------- 100-page / ~20 MB PDF ----------------------------- */

/**
 * `pages` pages, each with a heading, a paragraph and a distinct noise PNG of
 * `imageSide`² pixels (≈ imageSide² × 3 bytes, pdfTeX copies the PNG stream). The defaults give
 * 100 × 256²×3 ≈ 19.7 MB of image data, i.e. a ~20 MB PDF.
 */
export function writeBigPdfProject(dir: string, pages = 100, imageSide = 256): { pages: number; imageBytes: number } {
  const rand = prng(3);
  fs.mkdirSync(path.join(dir, 'img'), { recursive: true });
  let imageBytes = 0;
  const body: string[] = [];
  for (let p = 1; p <= pages; p++) {
    const png = noisePng(imageSide, imageSide, 1000 + p);
    imageBytes += png.length;
    const name = `p${String(p).padStart(3, '0')}`;
    fs.writeFileSync(path.join(dir, 'img', `${name}.png`), png);
    body.push(
      `\\section*{Page ${p}}`,
      `${sentence(rand)} ${sentence(rand)} ${sentence(rand)}`,
      '',
      '\\begin{center}',
      `\\includegraphics[width=0.8\\linewidth]{img/${name}.png}`,
      '\\end{center}',
      '',
      `${sentence(rand)} ${sentence(rand)}`,
      '\\clearpage',
    );
  }
  const preamble = PREAMBLE.filter((l) => !l.startsWith('\\maketitle') && !l.startsWith('\\tableofcontents'));
  fs.writeFileSync(path.join(dir, 'main.tex'), [...preamble, ...body, '\\end{document}', ''].join('\n'));
  return { pages, imageBytes };
}
