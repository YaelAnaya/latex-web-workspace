import { useStaleNotice } from '@/components/app/states/use-stale-notice';

/** The parts of a TanStack query the "Aviso" notice needs. */
export interface NoticeQuery {
  isError: boolean;
  error: unknown;
  errorUpdatedAt: number;
  dataUpdatedAt: number;
  data: unknown;
  isFetching: boolean;
  refetch: () => unknown;
}

/** Stale-data notice state for a list query: failing, toast open/dismissed, whether data exists. */
export function useQueryNotice(query: NoticeQuery) {
  const notice = useStaleNotice(query.isError ? query.errorUpdatedAt : null);
  return { ...notice, query, hasData: query.data !== undefined && query.dataUpdatedAt > 0 };
}

export type QueryNoticeState = ReturnType<typeof useQueryNotice>;
