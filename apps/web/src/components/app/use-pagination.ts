import { useMemo, useState } from 'react';

export const PAGE_SIZES = [25, 50, 100] as const;

export interface Pagination {
  page: number;
  pageCount: number;
  pageSize: number;
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
}

/** Client-side paging for a root-view table; the page is clamped when rows shrink (filter, tab). */
export function usePagination<T>(rows: readonly T[], initialSize: number = PAGE_SIZES[1]) {
  const [pageSize, setPageSizeRaw] = useState(initialSize);
  const [requested, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(requested, pageCount - 1);
  const pageRows = useMemo(() => rows.slice(page * pageSize, (page + 1) * pageSize), [rows, page, pageSize]);
  const pagination: Pagination = {
    page,
    pageCount,
    pageSize,
    setPage: (p) => setPage(Math.max(0, Math.min(p, pageCount - 1))),
    setPageSize: (size) => {
      setPageSizeRaw(size);
      setPage(0);
    },
  };
  return { pageRows, pagination };
}
