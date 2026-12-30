import { describe, expect, it } from 'vitest';
import { describeRange, locateAnchor } from './text-anchor';

function layer(html: string): HTMLElement {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div;
}
const PAGE = '<span>The model runs</span><br><span>in 3 ms. The</span> <span>model runs</span><br><span>on a phone.</span>';

describe('text anchors', () => {
  it('describes a selection and finds it again when the lines break elsewhere', () => {
    const page = layer(PAGE);
    const range = document.createRange();
    range.setStart(page.querySelectorAll('span')[0]!.firstChild!, 10);
    range.setEnd(page.querySelectorAll('span')[1]!.firstChild!, 7);
    const anchor = describeRange(page, range)!;
    expect(anchor).toEqual({ quote: 'runs in 3 ms', prefix: 'The model ', suffix: '. The model runs on a phone.' });
    const other = layer('<span>The model runs in</span><br><span>3 ms.</span>');
    expect(locateAnchor(other, anchor)!.toString()).toBe('runs in3 ms');
  });

  it('tells equal passages apart by what surrounds them', () => {
    const page = layer(PAGE);
    const second = locateAnchor(page, { quote: 'model runs', prefix: '3 ms. The ', suffix: ' on a' })!;
    expect(second.startContainer.parentElement).toBe(page.querySelectorAll('span')[2]);
    const first = locateAnchor(page, { quote: 'model runs', prefix: 'The ', suffix: ' in 3' })!;
    expect(first.startContainer.parentElement).toBe(page.querySelectorAll('span')[0]);
  });

  it('says when the text is not there', () => {
    expect(locateAnchor(layer(PAGE), { quote: 'energy', prefix: '', suffix: '' })).toBeNull();
    const page = layer(PAGE);
    const range = document.createRange();
    range.selectNodeContents(document.body);
    expect(describeRange(page, range)).toBeNull();
  });
});
