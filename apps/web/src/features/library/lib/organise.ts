/** Pure rules of how a person organises the library (ADR-0016): the tree of collections and batch checks. */
import type { Collection, Reference, Tag } from '@/lib/api-contract';
import { fold } from './reference';

export type TagColor = Tag['color'];
export type ReadingState = Reference['readingState'];
export const READING_STATES: readonly ReadingState[] = ['unread', 'reading', 'read'];
export const TAG_COLORS: readonly TagColor[] = ['blue', 'green', 'orange', 'purple', 'teal', 'red', 'yellow', 'gray'];
export const TAG_DOT: Record<TagColor, string> = {
  gray: 'bg-neutral-400',
  red: 'bg-red-500',
  orange: 'bg-orange-500',
  yellow: 'bg-yellow-400',
  green: 'bg-green-600',
  teal: 'bg-teal-500',
  blue: 'bg-blue-500',
  purple: 'bg-purple-500',
};

export interface CollectionNode {
  id: string;
  name: string;
  /** `Models / Small`. */
  path: string;
  depth: number;
  parentId: string | null;
  /** Itself and the collections it is inside of, outermost first. */
  lineage: readonly string[];
}

/** Parents before their children, each level by name. A parent that is not in the list counts as none. */
export function collectionTree(collections: readonly Collection[]): CollectionNode[] {
  const known = new Set(collections.map((c) => c.id));
  const children = new Map<string | null, Collection[]>();
  for (const c of collections) {
    const parent = c.parentId && known.has(c.parentId) ? c.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), c]);
  }
  const out: CollectionNode[] = [];
  const visit = (parent: CollectionNode | null) => {
    const level = (children.get(parent?.id ?? null) ?? []).toSorted((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    for (const c of level) {
      const node = { id: c.id, name: c.name, path: parent ? `${parent.path} / ${c.name}` : c.name, depth: parent ? parent.depth + 1 : 0, parentId: parent?.id ?? null, lineage: [...(parent?.lineage ?? []), c.id] };
      out.push(node);
      visit(node);
    }
  };
  visit(null);
  return out;
}

/** Where a collection can move: anywhere but itself and what is inside it. */
export const parentsFor = (tree: readonly CollectionNode[], id: string) => tree.filter((node) => !node.lineage.includes(id));

export type Checked = boolean | 'indeterminate';
/** Whether every reference, some or none has it. */
export function checkedIn(references: readonly Reference[], has: (r: Reference) => boolean): Checked {
  const count = references.filter(has).length;
  return count === 0 ? false : count === references.length ? true : 'indeterminate';
}

const clean = (name: string) => fold(name.trim().replace(/\s+/g, ' '));
export const sameName = (a: string, b: string) => clean(a) === clean(b);
export const matches = (name: string, query: string) => clean(name).includes(clean(query));
/** Colours take turns, so that new tags can be told apart without choosing. */
export const nextColor = (tags: readonly Tag[]): TagColor => TAG_COLORS[tags.length % (TAG_COLORS.length - 1)]!;
