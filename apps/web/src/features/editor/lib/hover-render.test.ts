import { describe, expect, it } from 'vitest';
import { renderHoverContent } from './hover-render';

describe('renderHoverContent (sanitised hover)', () => {
  it('never creates elements from HTML in the payload', () => {
    const el = renderHoverContent('<img src=x onerror="alert(1)"><script>alert(2)</script> **bold** <a href="javascript:x">link</a>', 'markdown');
    expect(el.querySelector('img, script, a, iframe')).toBeNull();
    expect(el.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(el.textContent).toContain('<script>alert(2)</script>');
    expect(el.querySelector('strong')?.textContent).toBe('bold');
    for (const node of el.querySelectorAll('*')) {
      expect([...node.attributes].map((a) => a.name).filter((n) => n !== 'class')).toEqual([]);
    }
  });

  it('renders the safe markdown subset: code fences, inline code, emphasis, lists, headings', () => {
    const md = ['# \\section', '', 'Starts a *new* section with `\\section{title}`.', '', '```latex', '\\section{Intro}', '```', '', '- one', '- two'].join('\n');
    const el = renderHoverContent(md, 'markdown');
    expect(el.querySelector('p strong')?.textContent).toBe('\\section');
    expect(el.querySelector('em')?.textContent).toBe('new');
    expect(el.querySelector('p code')?.textContent).toBe('\\section{title}');
    expect(el.querySelector('pre code')?.textContent).toBe('\\section{Intro}');
    expect([...el.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['one', 'two']);
  });

  it('keeps TeX backslashes and underscores in identifiers', () => {
    const el = renderHoverContent('Use \\thesis\\_title or my_macro_name', 'markdown');
    expect(el.textContent).toBe('Use \\thesis_title or my_macro_name');
  });

  it('renders plaintext verbatim', () => {
    const el = renderHoverContent('**not bold** <b>x</b>', 'plaintext');
    expect(el.querySelector('strong, b')).toBeNull();
    expect(el.querySelector('pre')?.textContent).toBe('**not bold** <b>x</b>');
  });
});
