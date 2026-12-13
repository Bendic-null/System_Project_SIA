import { useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../api/client';
import { tableQuery, updateTableQuery, useWorkspaceLocation, workspacePageSize, type WorkspaceFilterKey, type WorkspaceTableId } from './workspaceLocation';

export interface Pagination {
  total_count: number;
  total_pages: number;
  current_page: number;
  page_size: number;
  has_next: boolean;
  has_prev: boolean;
}

interface TablePage<T> { items: T[]; pagination: Pagination }

export interface WorkspaceTableConfig {
  id: WorkspaceTableId;
  path: string;
  statuses: readonly string[];
  sorts: readonly (readonly [key: string, label: string])[];
  filters?: readonly WorkspaceFilterKey[];
}

function integer(value: string | undefined, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

function readQuery(location: string, config: WorkspaceTableConfig, siteId: string | undefined) {
  const url = tableQuery(new URLSearchParams(location), config.id);
  const page = integer(url.page, 1, 1);
  const pageSize = integer(url.page_size, workspacePageSize(config.id), 5, 100);
  const search = url.search?.trim() ?? '';
  const statusFilter = url.status && config.statuses.includes(url.status) ? url.status : 'ALL';
  const sortBy = config.sorts.some(([key]) => key === url.sort_by) ? url.sort_by! : '';
  const sortDir = url.sort_dir === 'asc' ? 'asc' : 'desc';
  const filters = Object.fromEntries((config.filters ?? []).map((key) => [key, url[key] ?? '']));
  const params = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
  if (siteId) params.set('site_id', siteId);
  if (search) params.set('search', search);
  if (statusFilter !== 'ALL') params.set('status', statusFilter);
  if (sortBy) {
    params.set('sort_by', sortBy);
    params.set('sort_dir', sortDir);
  }
  for (const [key, value] of Object.entries(filters)) {
    if (value) params.set(key, value);
  }
  return { page, pageSize, search, statusFilter, sortBy, sortDir, filters, path: config.path + '?' + params };
}

export function useAsyncWorkspaceTable<T>(
  api: ApiClient, config: WorkspaceTableConfig, siteId: string | undefined, revision: number,
) {
  const location = useWorkspaceLocation();
  const query = readQuery(location, config, siteId);
  const requestKey = JSON.stringify([query.path, revision]);
  const [data, setData] = useState<{ key: string; page: TablePage<T> }>();
  const [failed, setFailed] = useState<{ key: string; error: Error }>();
  const [inFlight, setInFlight] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const activeRequest = useRef<AbortController | null>(null);
  const isDebouncing = draft !== null;

  useEffect(() => {
    const restore = () => {
      window.clearTimeout(timer.current);
      setDraft(null);
    };
    window.addEventListener('popstate', restore);
    return () => {
      window.removeEventListener('popstate', restore);
      window.clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    if (isDebouncing) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    const isCurrent = () => !controller.signal.aborted && activeRequest.current === controller
      && readQuery(window.location.search, config, siteId).path === query.path;
    setInFlight(true);
    setFailed(undefined);
    api.get<TablePage<T>>(query.path, controller.signal).then((result) => {
      if (isCurrent()) setData({ key: requestKey, page: result });
    }).catch((cause: unknown) => {
      if (isCurrent()) setFailed({ key: requestKey, error: cause instanceof Error ? cause : new Error(String(cause)) });
    }).finally(() => {
      if (isCurrent()) setInFlight(false);
    });
    return () => controller.abort();
  }, [api, config, isDebouncing, query.path, requestKey, siteId]);

  function update(changes: Parameters<typeof updateTableQuery>[1]) {
    window.clearTimeout(timer.current);
    setDraft(null);
    updateTableQuery(config.id, { ...(draft === null ? {} : { search: draft.trim() }), ...changes });
  }

  const error = failed?.key === requestKey ? failed.error : null;
  const isFetching = isDebouncing || inFlight || (data?.key !== requestKey && !error);
  return {
    items: data?.page.items ?? [],
    pagination: data?.page.pagination,
    page: data?.key === requestKey ? data.page.pagination.current_page : query.page,
    pageSize: query.pageSize,
    defaultPageSize: workspacePageSize(config.id),
    search: draft ?? query.search,
    statusFilter: query.statusFilter,
    sortBy: query.sortBy,
    sortDir: query.sortDir,
    filters: query.filters,
    isLoading: !data && isFetching,
    isFetching,
    error,
    setPage: (page: number) => update({ page: String(page) }),
    setPageSize: (size: number) => update({ page_size: String(size), page: '1' }),
    setSearch: (value: string) => {
      activeRequest.current?.abort();
      setDraft(value);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        updateTableQuery(config.id, { search: value.trim(), page: '1' });
        setDraft(null);
      }, 300);
    },
    setStatusFilter: (status: string) => update({ status, page: '1' }),
    setSortBy: (column: string) => update({ sort_by: column, sort_dir: column ? query.sortDir : 'desc', page: '1' }),
    setSortDir: (direction: 'asc' | 'desc') => update({ sort_dir: direction, page: '1' }),
    setFilter: (key: WorkspaceFilterKey, value: string) => update({ [key]: value, page: '1' }),
    clearFilters: () => update({
      ...Object.fromEntries((config.filters ?? []).map((key) => [key, ''])),
      search: '', status: 'ALL', sort_by: '', sort_dir: 'desc', page: '1',
    }),
  };
}

export type AsyncWorkspaceTable<T> = ReturnType<typeof useAsyncWorkspaceTable<T>>;
