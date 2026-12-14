import { useEffect, useId, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { CheckCircle2, Trash2 } from 'lucide-react';
import { cn, Feedback, type ViewProps } from '../components/ui';
import { formatNeededBy } from '../validation/neededBy';
import { WorkspaceQueue } from '../components/WorkspacePaginationBar';
import { useAsyncWorkspaceTable } from '../hooks/useAsyncWorkspaceTable';
import { useAction } from '../hooks/useWorkflowGuard';
import type { PR, PRDetail, User } from '../types/workflow';
import { tables } from '../types/workspaceTables';
import PurchaseRequestDetail, { PurchaseRequestStatus, type PurchaseRequestDetailHandle } from './PurchaseRequestDetail';
import type { IssuePrefill } from './Requisition';

const canDelete = (row: PR, user: User) => row.status === 'DRAFT' && row.requestor_id === user.user_id && user.role === 'REQUESTOR';
const approvalQueue = { ...tables.requests, statuses: ['PENDING_ODM', 'APPROVED', 'RETURNED', 'REJECTED'] };
const deleteHint = 'Only Draft purchase requests can be deleted. Rejected requests are retained for audit history.';

function SelectPage({ all, some, disabled, toggle }: { all: boolean; some: boolean; disabled: boolean; toggle: () => void }) {
  const checkbox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (checkbox.current) checkbox.current.indeterminate = some && !all;
  }, [all, some]);
  return <input type="checkbox" ref={checkbox} aria-label="Select all deletable requests on this page"
    checked={all} disabled={disabled} onChange={toggle} className="pr-check" />;
}

interface Props extends Pick<ViewProps, 'api' | 'user' | 'site' | 'catalog' | 'revision'> {
  selection: string | null;
  select: Dispatch<SetStateAction<string | null>>;
  goToInventory: (prefill: IssuePrefill) => void;
}

export default function PurchaseRequestQueue({ api, user, site, catalog, revision, selection, select, goToInventory }: Props) {
  const heading = useId();
  const detailHeading = useId();
  const modalHeading = useId();
  const modalWarning = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const detailPane = useRef<PurchaseRequestDetailHandle>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [deleteTargets, setDeleteTargets] = useState<PR[]>([]);
  const [details, setDetails] = useState<Record<string, PRDetail>>({});
  const [closingPrId, setClosingPrId] = useState<string | null>();
  const [loadError, setLoadError] = useState<{ id: string; message: string }>();
  const [toast, setToast] = useState('');
  const config = user.role === 'ODM' ? approvalQueue : tables.requests;
  const allowDelete = user.role === 'REQUESTOR';
  const table = useAsyncWorkspaceTable<PR>(api, config, site.site_id, revision);
  const deletion = useAction(api);
  const eligible = table.items.filter((row) => canDelete(row, user));
  const selected = eligible.filter((row) => selectedIds.has(row.pr_id));
  const allSelected = eligible.length > 0 && eligible.length === selected.length;
  const detailId = selection ?? closingPrId;
  const current = detailId ? details[detailId] : undefined;
  const currentRow = table.items.find((row) => row.pr_id === detailId);
  const fetchingDetail = Boolean(detailId && !current && loadError?.id !== detailId);

  useEffect(() => {
    if (!closingPrId) return;
    const timer = window.setTimeout(() => setClosingPrId(null), 170);
    return () => window.clearTimeout(timer);
  }, [closingPrId]);

  useEffect(() => {
    if (!selection) return;
    const controller = new AbortController();
    api.get<PRDetail>(`/purchase-requests/${selection}`, controller.signal).then((detail) => {
      if (!controller.signal.aborted) {
        setDetails((old) => ({ ...old, [selection]: detail }));
        setLoadError(undefined);
      }
    }).catch((cause: Error) => {
      if (!controller.signal.aborted) setLoadError({ id: selection, message: cause.message });
    });
    return () => controller.abort();
  }, [api, selection, revision]);

  useEffect(() => {
    if (table.isFetching) return;
    const ids = new Set(table.items.filter((row) => canDelete(row, user)).map((row) => row.pr_id));
    setSelectedIds((old) => {
      const remaining = new Set([...old].filter((id) => ids.has(id)));
      return remaining.size === old.size ? old : remaining;
    });
  }, [table.items, table.isFetching, user]);

  useEffect(() => {
    if (deleteTargets.length && !dialog.current?.open) dialog.current?.showModal();
  }, [deleteTargets]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  function toggle(id: string) {
    setSelectedIds((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function confirmDelete() {
    const ids = deleteTargets.map((row) => row.pr_id);
    if (!ids.length) return;
    const single = ids.length === 1;
    const path = single ? `/purchase-requests/${ids[0]}` : '/purchase-requests/bulk-delete';
    void deletion.submit<{ deleted_ids: string[] }>(path, single ? undefined : { pr_ids: ids }, '',
      ({ deleted_ids }) => {
        const removed = new Set(deleted_ids);
        setSelectedIds((old) => new Set([...old].filter((id) => !removed.has(id))));
        setDetails((old) => Object.fromEntries(Object.entries(old).filter(([id]) => !removed.has(id))));
        select((id) => id && removed.has(id) ? null : id);
        dialog.current?.close();
        setToast(`Deleted ${removed.size} ${removed.size === 1 ? 'request' : 'requests'}`);
      }, single ? 'DELETE' : 'POST');
  }

  function askToDelete(requests: PR[]) {
    deletion.clearFeedback();
    setDeleteTargets(requests);
  }

  function closeDetail() {
    if (!selection) return;
    const trigger = document.getElementById(`${detailHeading}-trigger-${selection}`);
    (trigger ?? document.getElementById(heading))?.focus({ preventScroll: true });
    setClosingPrId(window.matchMedia('(prefers-reduced-motion: reduce)').matches ? null : selection);
    select(null);
  }

  function toggleDetail(prId: string) {
    if (selection === prId) {
      if (detailPane.current) detailPane.current.requestCollapse();
      else closeDetail();
      return;
    }
    if (closingPrId) setClosingPrId(null);
    select(prId);
  }

  return <section aria-labelledby={heading} className="request-queue overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
    <div className="panel-head"><div><h2 id={heading} tabIndex={-1}>Purchase Request Queue</h2><p>{site.site_name}</p></div></div>
    {selected.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-4 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-3 text-rose-900">
        <strong>{selected.length} {selected.length === 1 ? 'request' : 'requests'} selected</strong>
        <button type="button" className="font-medium underline underline-offset-2" onClick={() => setSelectedIds(new Set())}>Clear selection</button>
      </div>
      <button type="button" className="btn bg-rose-600 text-white hover:bg-rose-700" onClick={() => askToDelete(selected)}>
        <Trash2 size={15} /> Delete Selected ({selected.length})
      </button>
    </div>}
    <WorkspaceQueue table={table} config={config} placeholder="PR number, purpose, or item">
      <div className="table-wrap pr-master-table" data-selectable={allowDelete}>
        <table>
          <thead><tr>
            {allowDelete && <th scope="col"><SelectPage all={allSelected} some={selected.length > 0} disabled={eligible.length === 0}
              toggle={() => setSelectedIds(allSelected ? new Set() : new Set(eligible.map((row) => row.pr_id)))} /></th>}
            {['Reference', 'Purpose', 'Requestor', 'Needed by', 'Status'].map((label) => <th key={label} scope="col">{label}</th>)}
            {allowDelete && <th scope="col" aria-label="Actions" />}
          </tr></thead>
          <tbody>{table.items.map((request) => {
            const active = selection === request.pr_id;
            const deletable = canDelete(request, user);
            return <tr key={request.pr_id} data-active={active} onClick={() => toggleDetail(request.pr_id)}
              className={cn('cursor-pointer hover:bg-sky-50/50', active && 'pr-active-row bg-sky-50/80')}>
              {allowDelete && <td>
                <span title={deletable ? undefined : deleteHint} onClick={(event) => event.stopPropagation()}
                  className={cn('inline-flex', !deletable && 'cursor-not-allowed')}>
                  <input type="checkbox" className={cn('pr-check', !deletable && 'pointer-events-none opacity-40 cursor-not-allowed')}
                    aria-label={`Select ${request.pr_number}`} disabled={!deletable}
                    checked={deletable && selectedIds.has(request.pr_id)} onChange={() => toggle(request.pr_id)} />
                </span>
              </td>}
              <td><button type="button" id={`${detailHeading}-trigger-${request.pr_id}`} className="text-btn mono nowrap"
                aria-pressed={active} aria-controls={active ? detailHeading : undefined}
                onClick={(event) => { event.stopPropagation(); toggleDetail(request.pr_id); }}>{request.pr_number}</button>
                <small>Version {request.version ?? 1}</small></td>
              <td>{request.purpose}</td><td>{request.requestor_name}</td>
              <td className="nowrap">{formatNeededBy(request.needed_by_date)}</td>
              <td><PurchaseRequestStatus status={request.status} /></td>
              {allowDelete && <td>{deletable && <button type="button" className="btn small destructive hover:bg-rose-100" aria-label={`Delete ${request.pr_number}`}
                onClick={(event) => { event.stopPropagation(); askToDelete([request]); }}><Trash2 size={16} /></button>}</td>}
            </tr>;
          })}</tbody>
        </table>
      </div>
    </WorkspaceQueue>

    {!detailId && closingPrId === undefined && <p className="border-t border-slate-200 bg-slate-50/60 px-4 py-3 text-sm text-slate-600">
      Select a purchase request to review its line items.
    </p>}
    {detailId && <section id={detailHeading} aria-label="Purchase request details" aria-busy={fetchingDetail}
      inert={!selection} className={cn('border-t-2 border-slate-200 bg-slate-50/60 p-4 sm:p-6', !selection && 'pr-detail-closing')}>
      {current ? <>
            {loadError?.id === detailId && <div className="notice danger mb-3" role="alert">{loadError.message}</div>}
            <PurchaseRequestDetail key={detailId} ref={detailPane} detail={current} row={currentRow} api={api} user={user} site={site} catalog={catalog}
              select={select} goToInventory={goToInventory} onClose={closeDetail}
              onSaved={(detail) => {
                setDetails((old) => ({ ...old, [detail.pr.pr_id]: detail }));
                select((id) => id === detailId ? detail.pr.pr_id : id);
                setToast('Changes saved');
              }}
              onSubmitted={(result) => {
                setSelectedIds((old) => new Set([...old].filter((id) => id !== detailId)));
                setDetails((old) => {
                  const entry = old[detailId];
                  return entry ? { ...old, [detailId]: { ...entry, pr: {
                    ...entry.pr, status: result.status, is_urgent: result.is_urgent,
                    decision_reason: null, odm_decision_reason: null, decision_role: null,
                  } } } : old;
                });
              }} />
          </> : <>
            {fetchingDetail ? <div className="workspace-skeleton" role="status" aria-label="Loading purchase request details"><span /><span /></div>
              : <div className="notice danger" role="alert">{loadError?.message}</div>}
          </>}
    </section>}

    {allowDelete && <dialog ref={dialog} role="alertdialog" className="confirm-dialog" aria-labelledby={modalHeading} aria-describedby={modalWarning}
      onCancel={(event) => { if (deletion.busy) event.preventDefault(); }}
      onClose={() => setDeleteTargets([])}>
      <h3 id={modalHeading} className="text-lg font-bold text-slate-900">Delete purchase {deleteTargets.length === 1 ? 'request' : 'requests'}?</h3>
      <p id={modalWarning} className="text-sm text-slate-700">Deletion is permanent. These requests and their line items will be removed.</p>
      <ul className="mb-4 max-h-44 space-y-1 overflow-auto rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm font-medium text-rose-900">
        {deleteTargets.map((row) => <li className="mono" key={row.pr_id}>{row.pr_number}</li>)}
      </ul>
      {deletion.error && <div className="mb-3"><Feedback action={deletion} /></div>}
      <div className="actions">
        <button type="button" className="btn secondary" autoFocus disabled={deletion.busy} onClick={() => dialog.current?.close()}>Cancel</button>
        <button type="button" className="btn bg-rose-600 text-white hover:bg-rose-700" disabled={deletion.busy} onClick={confirmDelete}>
          Confirm Delete ({deleteTargets.length})
        </button>
      </div>
    </dialog>}
    {toast && <div role="status" className="fixed right-4 bottom-4 z-10 mb-[env(safe-area-inset-bottom)] flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-900 shadow-sm sm:right-6 sm:bottom-6">
      <CheckCircle2 size={17} />{toast}
    </div>}
  </section>;
}
