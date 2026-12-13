/** The flat, grouped list the panel windows over: group headers are items of the list. */
import type { BibRecord } from './merge';

export const FILTER = { ALL: 'all', USED: 'used', UNUSED: 'unused' } as const;
export type Filter = (typeof FILTER)[keyof typeof FILTER];

export const GROUP = { USED: 'used', REST: 'rest' } as const;
export type Group = (typeof GROUP)[keyof typeof GROUP];

export type ListItem =
  | { kind: 'header'; group: Group; count: number }
  | {
      kind: 'entry';
      record: BibRecord;
      /** 1-based position among the entries (continues across groups). */
      ordinal: number;
      /** Times the key is cited in the active document. */
      uses: number;
    };

/** "En este archivo" (cited in the active document) then "Resto"; empty groups have no header. */
export function buildItems(records: readonly BibRecord[], uses: ReadonlyMap<string, number>, filter: Filter): ListItem[] {
  const used: BibRecord[] = [];
  const rest: BibRecord[] = [];
  for (const record of records) ((uses.get(record.key) ?? 0) > 0 ? used : rest).push(record);
  const groups: Array<[Group, BibRecord[]]> = [];
  if (filter !== FILTER.UNUSED) groups.push([GROUP.USED, used]);
  if (filter !== FILTER.USED) groups.push([GROUP.REST, rest]);
  const items: ListItem[] = [];
  let ordinal = 0;
  for (const [group, members] of groups) {
    if (members.length === 0) continue;
    items.push({ kind: 'header', group, count: members.length });
    for (const record of members) items.push({ kind: 'entry', record, ordinal: ++ordinal, uses: uses.get(record.key) ?? 0 });
  }
  return items;
}
