import { useId, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import type { AsyncWorkspaceTable, WorkspaceTableConfig } from '../hooks/useAsyncWorkspaceTable';
import { display, qty } from './ui';

const pageSizes = [10, 25, 50];

type PaginationControls = Pick<AsyncWorkspaceTable<unknown>,
  'pagination' | 'pageSize' | 'defaultPageSize' | 'isFetching' | 'setPage' | 'setPageSize'>;

export function WorkspacePaginationBar({ pagination, pageSize, defaultPageSize, isFetching, setPage, setPageSize }: PaginationControls) {
  const pageSizeId = useId();
  const count = pagination?.total_count ?? 0;
  const page = pagination?.current_page ?? 1;
  const size = pagination?.page_size ?? pageSize;
  const start = count ? (page - 1) * size + 1 : 0;
  const end = Math.min(page * size, count);
  const sizes = [...new Set([defaultPageSize, ...pageSizes])].sort((a, b) => a - b);
  return <div className="workspace-pagination">
    <span>{pagination ? `Showing ${qty(start)}–${qty(end)} of ${qty(count)}` : 'Showing —'}</span>
    <div className="workspace-page-size"><label htmlFor={pageSizeId}>Page size</label>
      <select id={pageSizeId} value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>
        {!sizes.includes(pageSize) && <option value={pageSize}>{pageSize}</option>}
        {sizes.map((size) => <option key={size} value={size}>{size}</option>)}
      </select>
    </div>
    <div className="workspace-page-actions">
      <button type="button" className="btn secondary small" disabled={!pagination?.has_prev || isFetching}
        onClick={() => setPage(page - 1)}><ChevronLeft size={14} /> Prev</button>
      <span>Page {qty(page)} of {qty(Math.max(1, pagination?.total_pages ?? 1))}</span>
      <button type="button" className="btn secondary small" disabled={!pagination?.has_next || isFetching}
        onClick={() => setPage(page + 1)}>Next <ChevronRight size={14} /></button>
    </div>
  </div>;
}

export function WorkspaceQueue({ table, config, placeholder, filters, children }: {
  table: AsyncWorkspaceTable<unknown>;
  config: WorkspaceTableConfig;
  placeholder: string;
  filters?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return <>
    <div className="workspace-toolbar">
      <label className="workspace-search">
        <span className="sr-only">Search</span><Search size={15} aria-hidden="true" />
        <input type="search" value={table.search} placeholder={placeholder}
          onChange={(event) => table.setSearch(event.target.value)} />
      </label>
      {config.statuses.length > 0 && <div className="workspace-control"><label htmlFor={id + '-status'}>Status</label>
        <select id={id + '-status'} value={table.statusFilter} onChange={(event) => table.setStatusFilter(event.target.value)}>
          <option value="ALL">All statuses</option>
          {config.statuses.map((status) => <option value={status} key={status}>{display(status)}</option>)}
        </select>
      </div>}
      {filters}
      {config.sorts.length > 0 && <><div className="workspace-control"><label htmlFor={id + '-sort'}>Sort by</label>
        <select id={id + '-sort'} value={table.sortBy} onChange={(event) => table.setSortBy(event.target.value)}>
          <option value="">Default order</option>
          {config.sorts.map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select>
      </div>
      <div className="workspace-control"><label className="sr-only" htmlFor={id + '-direction'}>Sort direction</label>
        <select id={id + '-direction'} disabled={!table.sortBy} value={table.sortDir} onChange={(event) =>
          table.setSortDir(event.target.value === 'asc' ? 'asc' : 'desc')}>
          <option value="desc">Descending</option><option value="asc">Ascending</option>
        </select>
      </div></>}
      <span className="workspace-updating" role="status">
        {table.isLoading ? 'Loading…' : table.isFetching ? 'Updating…' : ''}
      </span>
    </div>
    <div className="workspace-results" aria-busy={table.isFetching}>
      {table.error && <div className="notice danger workspace-error" role="alert">{table.error.message}</div>}
      {table.items.length ? children : table.isFetching
        ? <div className="workspace-skeleton" aria-hidden="true"><span /><span /></div>
        : !table.error && <div className="workspace-empty">
          <p>No matching records found</p>
          <button type="button" className="btn secondary small" onClick={table.clearFilters}>Clear filters</button>
        </div>}
    </div>
    <WorkspacePaginationBar {...table} />
  </>;
}
