import { describe, expect, it } from 'vitest';
import { collectionTree, parentsFor, sameName } from './organise';

const c = (id: string, name: string, parentId?: string) => ({ id, name, parentId, referenceCount: 0 });

describe('collections', () => {
  const tree = collectionTree([c('3', 'Zeta'), c('2', 'Small', '1'), c('1', 'Models'), c('4', 'Quantized', '2'), c('5', 'Lost', 'gone')]);

  it('puts each one under its parent, by name', () => {
    expect(tree.map((n) => [n.path, n.depth])).toEqual([['Lost', 0], ['Models', 0], ['Models / Small', 1], ['Models / Small / Quantized', 2], ['Zeta', 0]]);
  });

  it('never offers to move one inside itself', () => {
    expect(parentsFor(tree, '1').map((n) => n.name)).toEqual(['Lost', 'Zeta']);
    expect(parentsFor(tree, '4').map((n) => n.name)).toEqual(['Lost', 'Models', 'Small', 'Zeta']);
  });

  it('compares names like the server', () => expect([sameName(' tiny  ML', 'Tiny ml'), sameName('a', 'b')]).toEqual([true, false]));
});
