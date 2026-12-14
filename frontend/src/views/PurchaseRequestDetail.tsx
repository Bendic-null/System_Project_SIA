import { DocumentLink } from '../components/DocumentLink';
import { useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { ArrowRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { ApiError } from '../api/client';
import { ComplianceUpload, useComplianceUploads } from '../components/ComplianceUpload';
import { NeededByField } from '../components/NeededByField';
import { cn, DecisionForm, display, Feedback, Field, formData, qty, Table, useFormValidation, value } from '../components/ui';
import type { ViewProps } from '../components/ui';
import { useAction, useWorkflowGuard } from '../hooks/useWorkflowGuard';
import type { PR, PRDetail, PRLine, PRStockConversion, PRSubmission } from '../types/workflow';
import { formatAuditTimestamp } from '../utils/formatters';
import { formatNeededBy, isCurrentNeededBy, neededByError } from '../validation/neededBy';
import { costCenterMaterialMessage, documentUrl, duplicateRequestItemMessage, quantity, submitPrSchema } from '../validation/workflowSchemas';
import type { IssuePrefill } from './Requisition';

const statusColors: Record<string, string> = {
  DRAFT: 'bg-slate-100 text-slate-700 border-slate-300',
  PENDING_ODM: 'bg-amber-50 text-amber-800 border-amber-300',
  PENDING_PURCHASING: 'bg-amber-50 text-amber-800 border-amber-300',
  APPROVED: 'bg-emerald-50 text-emerald-800 border-emerald-300',
  RETURNED: 'bg-orange-50 text-orange-800 border-orange-300',
  REJECTED: 'bg-rose-50 text-rose-800 border-rose-300',
  CONVERTED_TO_ISSUE: 'bg-indigo-50 text-indigo-800 border-indigo-300',
};
const statusLabels: Record<string, string> = { PENDING_ODM: 'Pending ODM', PENDING_PURCHASING: 'Pending Purchasing' };
const stockRedirectMessage = 'There is now sufficient stock available for the updated quantity. Please proceed to Request Stock Issue instead.';

export function PurchaseRequestStatus({ status }: { status: string }) {
  const label = statusLabels[status] ?? display(status);
  return <span className={cn('inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap',
    statusColors[status] ?? statusColors.DRAFT)}>{label}</span>;
}

interface EditableLine {
  id: string;
  original?: PRLine;
  itemType: string;
  materialId: string;
  uom: string;
  quantity: string;
  spec: string;
  document: string;
}

interface EditableHeader {
  neededBy: string;
  purpose: string;
  urgent: boolean;
  urgencyReason: string;
}

interface DraftEdit extends EditableHeader {
  token: string;
  lines: EditableLine[];
  original: EditableHeader & { lineCount: number };
}

const editableLines = (lines: PRLine[]): EditableLine[] => lines.map((line) => ({
  id: line.pr_line_id, original: line, itemType: line.item_type, materialId: line.material_id ?? '', uom: line.uom,
  quantity: String(line.requested_qty), spec: line.spec_description ?? '', document: line.food_safety_doc_url ?? '',
}));

function lineErrors(item: EditableLine) {
  const check = quantity.safeParse(item.quantity);
  return {
    quantity: !Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0
      ? 'Quantity must be greater than zero' : check.error?.issues[0]?.message,
    material: item.itemType === 'STANDARD' && !item.materialId ? 'Select a catalog item.' : undefined,
    uom: item.itemType === 'NON_STANDARD' && !item.uom.trim() ? 'Enter a unit of measure.' : undefined,
    spec: item.itemType === 'NON_STANDARD' && item.spec.trim().length < 20
      ? 'Describe the item in at least 20 characters.' : undefined,
    document: item.document.trim() && !documentUrl.safeParse(item.document).success
      ? 'Enter an http or https URL.' : undefined,
  };
}

function RequestLines({ items, editing, editLine, removeLine, api, catalog, site, onUploading, saving }: {
  items: EditableLine[]; editing: boolean;
  editLine: (id: string, change: Partial<EditableLine>) => void; removeLine: (id: string) => void;
  api: ViewProps['api']; catalog: ViewProps['catalog']; site: ViewProps['site'];
  onUploading: (id: string, uploading: boolean) => void; saving: boolean;
}) {
  return <div data-editing={editing} className="pr-line-table overflow-hidden rounded-lg border border-slate-200 bg-white">
    <Table headings={['Item / Spec', 'Type', 'Quantity', 'UoM', 'Compliance Doc', ...(editing ? ['Remove'] : [])]}>
      {items.map((item, index) => {
        const line = item.original;
        const errors: Partial<ReturnType<typeof lineErrors>> = editing ? lineErrors(item) : {};
        const spec = item.spec.trim();
        const validDoc = item.document && documentUrl.safeParse(item.document).success;
        const material = item.materialId ? catalog.find((entry) => entry.material_id === item.materialId) : undefined;
        const centerCode = line?.cost_center_code ?? (item.itemType === 'NON_STANDARD' && !line ? site.cost_centers[0]?.code : material?.default_cost_center_code);
        const centerName = line?.cost_center_name ?? (item.itemType === 'NON_STANDARD' && !line
          ? site.cost_centers[0]?.department_name : material?.default_cost_center_name);
        return <tr key={item.id}>
          <td className="pr-line-item">
            {line?.material_name && <div className="font-semibold">{line.material_name}</div>}
            {line?.item_code && <small className="mono">{line.item_code}</small>}
            {editing && !line && item.itemType === 'STANDARD' && <Field label={`Material for item ${index + 1}`} error={errors.material}>
              <select value={item.materialId} onChange={(event) => {
                const selected = catalog.find((entry) => entry.material_id === event.target.value);
                editLine(item.id, { materialId: selected?.material_id ?? '', uom: selected?.uom ?? '', document: '' });
              }}>
                <option value="">Select material</option>
                {catalog.filter((entry) => entry.is_standard && entry.is_active).map((entry) =>
                  <option key={entry.material_id} value={entry.material_id}
                    disabled={items.some((other) => other.id !== item.id && other.materialId === entry.material_id)}>
                    {entry.name}
                  </option>)}
              </select>
            </Field>}
            {editing && item.itemType === 'NON_STANDARD'
              ? <Field label={`Specification for item ${index + 1}`} className="pr-cell-field" error={errors.spec}>
                <textarea rows={2} value={item.spec} onChange={(event) => editLine(item.id, { spec: event.target.value })} />
              </Field> : spec ? <p className="whitespace-pre-wrap">{spec}</p> : line && !line.material_name && !line.item_code && '—'}
            {centerCode && <span className="tag mt-1 inline-block" title={centerName ?? undefined}>{centerCode}</span>}
          </td>
          <td>{editing && !line
            ? <Field label={`Type for item ${index + 1}`} className="pr-cell-field">
              <select value={item.itemType} onChange={(event) => editLine(item.id, {
                itemType: event.target.value, materialId: '', uom: '', spec: '', document: '',
              })}>
                <option value="STANDARD">Standard</option><option value="NON_STANDARD">Non-standard</option>
              </select>
            </Field> : display(item.itemType)}</td>
          <td className="pr-line-quantity">{editing
            ? <Field label={`Quantity for item ${index + 1}`} className="pr-cell-field" error={errors.quantity}>
              <input type="number" step="0.001" min="0.001" value={item.quantity}
                className={errors.quantity ? '!border-rose-500' : undefined}
                onChange={(event) => editLine(item.id, { quantity: event.target.value })} />
            </Field> : qty(item.quantity)}</td>
          <td>{editing && !line && item.itemType === 'NON_STANDARD'
            ? <Field label={`Unit of measure for item ${index + 1}`} className="pr-cell-field min-w-20" error={errors.uom}>
              <input value={item.uom} onChange={(event) => editLine(item.id, { uom: event.target.value })} />
            </Field> : item.uom || '—'}</td>
          <td className="pr-line-doc">{editing
            ? <div className="min-w-48"><ComplianceUpload key={`${item.itemType}:${item.materialId}`} api={api} label={`Compliance document for item ${index + 1}`}
              value={item.document} error={errors.document} disabled={saving} onChange={(document) => editLine(item.id, { document })}
              onUploading={onUploading} /></div>
            : validDoc ? <DocumentLink href={item.document!}>View document</DocumentLink> : '—'}</td>
          {editing && <td><button type="button" className="btn secondary small destructive"
            disabled={saving || items.length === 1 || Boolean(line?.linked_replenishment_id)}
            title={line?.linked_replenishment_id ? 'This item is linked to replenishment.' : items.length === 1 ? 'Keep at least one item.' : undefined}
            aria-label={`Remove item ${index + 1}`} onClick={() => removeLine(item.id)}><Trash2 size={15} /></button></td>}
        </tr>;
      })}
    </Table>
  </div>;
}

export interface PurchaseRequestDetailHandle { requestCollapse: () => void }

interface Props extends Pick<ViewProps, 'api' | 'user' | 'site' | 'catalog'> {
  ref?: Ref<PurchaseRequestDetailHandle>;
  detail: PRDetail;
  row?: PR;
  onSaved: (detail: PRDetail) => void;
  onSubmitted: (result: PRSubmission) => void;
  onClose: () => void;
  select: (id: string) => void;
  goToInventory: (prefill: IssuePrefill) => void;
}

export default function PurchaseRequestDetail({ ref, detail, row, api, user, site, catalog, onSaved, onSubmitted, onClose, select, goToInventory }: Props) {
  const { pr, lines } = detail;
  const [draft, setDraft] = useState<DraftEdit | null>(null);
  const [confirmation, setConfirmation] = useState('');
  const [extraConfirmed, setExtraConfirmed] = useState(false);
  const [urgent, setUrgent] = useState(Boolean(pr.is_urgent));
  const discardDialog = useRef<HTMLDialogElement>(null);
  const discardTitle = useId();
  const discardMessage = useId();
  const save = useAction(api);
  const { isUploading, setUploading } = useComplianceUploads();
  const submission = useAction(api);
  const conversion = useAction(api);
  const lastSubmittedDetail = useRef<PRDetail | null>(null);
  const { errors, validate } = useFormValidation();
  const { canAct } = useWorkflowGuard(user);
  const currentStatus = pr.status;
  const returned = currentStatus === 'RETURNED';
  const lastEvent = detail.audit_history.at(-1);
  const statusInSync = !row || row.status === currentStatus;
  const canEdit = statusInSync && !pr.revision_pr_id
    && canAct({ roles: ['REQUESTOR'], status: currentStatus, statuses: ['DRAFT', 'RETURNED'], owner: pr.requestor_id });
  const canSubmit = statusInSync && !pr.revision_pr_id && canAct('PR_SUBMIT', { status: currentStatus, owner: pr.requestor_id });
  const canResumeIssue = statusInSync && !pr.linked_issue_id
    && canAct({ roles: ['REQUESTOR'], status: currentStatus, statuses: ['CONVERTED_TO_ISSUE'], owner: pr.requestor_id });
  const canDecide = statusInSync && canAct({ roles: ['ODM'], status: currentStatus, statuses: ['PENDING_ODM'],
    otherActor: pr.requestor_id, version: pr.version, expectedVersion: row?.version ?? pr.version });
  const needsCoverage = detail.open_coverage.length > 0
    || (submission.error instanceof ApiError && submission.error.code === 'DUPLICATE_COVERAGE_DETECTED');
  const stockRedirect = submission.error instanceof ApiError && submission.error.code === 'STOCK_AVAILABLE_REDIRECT';
  const editing = draft !== null && canEdit;
  const items = editing ? draft.lines : editableLines(lines);
  const costCenters = new Map(items.map(({ original }) => [original?.cost_center_code ?? pr.cost_center_code,
    original?.cost_center_name ?? pr.cost_center_name]));
  const materialsById = new Map(catalog.map((item) => [item.material_id, item]));
  const selectedMaterials = items.flatMap(({ materialId }) => materialId ? [materialId] : []);
  const duplicateMaterial = selectedMaterials.length !== new Set(selectedMaterials).size;
  const invalidMaterials = pr.site_id !== site.site_id || !site.cost_centers.length
    || selectedMaterials.some((id) => {
      const item = materialsById.get(id);
      return !item?.is_active || !item.is_standard || !item.default_cost_center_id;
    });
  const coveredCount = items.filter((item) => item.itemType === 'STANDARD' && item.materialId && Number(item.quantity) > 0
    && Number(item.original?.available_qty ?? materialsById.get(item.materialId)?.available_qty) >= Number(item.quantity)).length;
  const stockBlocked = coveredCount > 0 || (stockRedirect && lastSubmittedDetail.current === detail);
  const allStocked = items.length > 0 && coveredCount === items.length && !duplicateMaterial;
  const invalidDate = editing && !isCurrentNeededBy(draft.neededBy);
  const invalidPurpose = editing && draft.purpose.trim().length < 10;
  const invalidUrgency = editing && draft.urgent && draft.urgencyReason.trim().length < 15;
  const stale = editing && draft.token !== detail.edit_token;
  const saveDisabled = save.busy || isUploading || invalidDate || invalidPurpose || invalidUrgency || stale || invalidMaterials || duplicateMaterial
    || items.some((item) => Object.values(lineErrors(item)).some(Boolean));
  const accuracyConfirmed = confirmation === detail.edit_token;
  const dirty = draft !== null && (
    draft.neededBy !== draft.original.neededBy || draft.purpose.trim() !== draft.original.purpose.trim()
    || draft.urgent !== draft.original.urgent || draft.urgencyReason.trim() !== draft.original.urgencyReason.trim()
    || draft.lines.length !== draft.original.lineCount
    || draft.lines.some(({ original, quantity, spec, document }) => !original || Number(quantity) !== Number(original.requested_qty)
      || spec.trim() !== (original.spec_description ?? '').trim()
      || document.trim() !== (original.food_safety_doc_url ?? '').trim())
  );
  const decisionReason = pr.decision_reason ?? pr.odm_decision_reason;

  function collapse() {
    setDraft(null);
    onClose();
  }

  useImperativeHandle(ref, () => ({
    requestCollapse() {
      if (save.busy || conversion.busy) return;
      if (dirty) discardDialog.current?.showModal();
      else collapse();
    },
  }));

  function saveChanges() {
    if (!draft || saveDisabled) return;
    if (!isCurrentNeededBy(draft.neededBy)) {
      setDraft({ ...draft });
      return;
    }
    void save.submit<PRDetail>(`/purchase-requests/${pr.pr_id}`, {
      edit_token: draft.token, site_id: pr.site_id, needed_by_date: draft.neededBy, purpose: draft.purpose,
      is_urgent: draft.urgent, urgency_reason: draft.urgent ? draft.urgencyReason.trim() : null,
      lines: draft.lines.map((item) => ({
        ...(item.original ? { pr_line_id: item.original.pr_line_id }
          : { item_type: item.itemType, material_id: item.materialId || null, uom: item.uom.trim() }),
        requested_qty: item.quantity,
        spec_description: item.spec.trim() || null, food_safety_doc_url: item.document.trim() || null,
      })),
    }, '', (updated) => {
      setDraft(null);
      setUrgent(Boolean(updated.pr.is_urgent));
      submission.clearFeedback();
      onSaved(updated);
    }, 'PUT');
  }

  function proceedToStockIssue() {
    if (editing || submission.busy || (!canResumeIssue && !(canSubmit && allStocked))) return;
    void conversion.submit<PRStockConversion>(`/purchase-requests/${pr.pr_id}/convert-to-issue`, {}, '', (result) => {
      goToInventory({ siteId: result.site_id, linkedRequest: { id: result.pr_id, costCenterId: result.cost_center_id },
        lines: result.lines.map((line) => ({ materialId: line.material_id, quantity: String(line.requested_qty) })) });
    });
  }

  const stockIssueButton = <button type="button" onClick={proceedToStockIssue}
    disabled={editing || submission.busy || conversion.busy || (!canResumeIssue && !allStocked)}
    title={editing ? 'Save or cancel your edits before converting the request' : undefined}
    className="btn bg-sky-600 text-white font-semibold ring-2 ring-sky-500/40 shadow-md hover:bg-sky-700">
    {canResumeIssue ? 'Continue to Stock Issue' : 'Proceed to Stock Issue'} <ArrowRight size={16} />
  </button>;

  return <div className="grid gap-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-lg font-bold text-slate-900">{pr.pr_number}</h3>
        <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-xs font-semibold text-slate-600">v{pr.version ?? 1}</span>
        <PurchaseRequestStatus status={currentStatus} />
        {lastEvent && <time dateTime={lastEvent.created_at} className="text-xs text-slate-600">
          {formatAuditTimestamp(lastEvent.created_at)}
        </time>}
      </div>
      <div className="actions empty:hidden">
        {editing ? <>
          <button type="button" className="btn bg-sky-600 text-white hover:bg-sky-700" onClick={saveChanges} disabled={saveDisabled}>Save Changes</button>
          <button type="button" className="btn text-slate-600 hover:bg-slate-100" disabled={save.busy} onClick={() => setDraft(null)}>Cancel</button>
        </> : canEdit ? <button type="button" className="btn border-slate-300! bg-white hover:bg-slate-100" disabled={submission.busy || conversion.busy}
          onClick={() => {
            save.clearFeedback();
            submission.clearFeedback();
            conversion.clearFeedback();
            setConfirmation(''); setExtraConfirmed(false);
            const original = { neededBy: pr.needed_by_date.slice(0, 10), purpose: pr.purpose, lineCount: lines.length,
              urgent: Boolean(pr.is_urgent), urgencyReason: pr.urgency_reason ?? '' };
            setDraft({ ...original, token: detail.edit_token, lines: editableLines(lines), original });
          }}><Pencil size={15} /> Edit Request</button>
          : pr.revision_pr_id && <button type="button" className="btn secondary" onClick={() => select(pr.revision_pr_id!)}>Open revision</button>}
      </div>
    </div>
    {returned && <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
      <div className="flex flex-wrap items-center gap-2">
        <strong>Returned by {pr.decision_role === 'PROCUREMENT_SPEC' ? 'Purchasing' : 'ODM'}</strong>
        <span className="rounded-full border border-amber-300 px-2 py-0.5 text-xs font-semibold">v{pr.version ?? 1}</span>
      </div>
      {decisionReason && <p className="mt-1 whitespace-pre-wrap">{decisionReason}</p>}
    </div>}
    <dialog ref={discardDialog} role="alertdialog" className="confirm-dialog" aria-labelledby={discardTitle} aria-describedby={discardMessage}>
      <h3 id={discardTitle}>Discard edits?</h3>
      <p id={discardMessage}>You have unsaved changes. Discard edits and close?</p>
      <div className="actions">
        <button type="button" className="btn secondary" autoFocus onClick={() => discardDialog.current?.close()}>Cancel</button>
        <button type="button" className="btn primary" onClick={() => { discardDialog.current?.close(); collapse(); }}>Discard and close</button>
      </div>
    </dialog>
    <dl className="grid gap-3 text-sm sm:grid-cols-3">
      <div><dt className="text-xs font-medium text-slate-600">Site</dt><dd className="mt-1 text-slate-900">{pr.site_name} ({pr.site_code})</dd></div>
      <div><dt className="text-xs font-medium text-slate-600">Cost centers</dt><dd className="mt-1 flex flex-wrap gap-1.5">
        {[...costCenters].map(([code, name]) => <span key={code} className="tag">{code} · {name}</span>)}
      </dd></div>
      {!editing && <div><dt className="text-xs font-medium text-slate-600">Needed by</dt><dd className="mt-1 text-slate-900">{formatNeededBy(pr.needed_by_date)}</dd></div>}
      {!editing && <div className="sm:col-span-3"><dt className="text-xs font-medium text-slate-600">Purpose</dt><dd className="mt-1 text-slate-900">{pr.purpose}</dd></div>}
    </dl>
    {editing && <div className="field-grid">
      <NeededByField value={draft.neededBy} error={invalidDate ? neededByError : undefined}
        onChange={(neededBy) => setDraft({ ...draft, neededBy })} />
      <Field label="Purpose" error={invalidPurpose ? 'Enter a purpose of at least 10 characters.' : undefined}>
        <textarea rows={2} value={draft.purpose} onChange={(event) => setDraft({ ...draft, purpose: event.target.value })} />
      </Field>
      <label className="check"><input type="checkbox" checked={draft.urgent}
        onChange={(event) => setDraft({ ...draft, urgent: event.target.checked })} /> Urgent request</label>
      {draft.urgent && <Field label="Urgency justification" error={invalidUrgency ? 'Enter at least 15 characters.' : undefined}>
        <textarea rows={2} value={draft.urgencyReason}
          onChange={(event) => setDraft({ ...draft, urgencyReason: event.target.value })} />
      </Field>}
    </div>}
    {!returned && decisionReason && <div className="notice info">{decisionReason}</div>}
    {stale && <div className="notice warning" role="alert">This request changed while you were editing. Cancel your edits to see the latest version.</div>}
    {(editing || canSubmit) && invalidMaterials && <div className="notice warning" role="alert">{costCenterMaterialMessage}</div>}
    {editing && duplicateMaterial && <div className="notice warning" role="alert">{duplicateRequestItemMessage}</div>}
    <RequestLines items={items} editing={editing} api={api} catalog={catalog} site={site} onUploading={setUploading} saving={save.busy}
      editLine={(id, change) => setDraft((old) => old && { ...old, lines: old.lines.map((line) => line.id === id ? { ...line, ...change } : line) })}
      removeLine={(id) => setDraft((old) => old && { ...old, lines: old.lines.filter((line) => line.id !== id) })} />
    {editing && <div className="actions"><button type="button" className="btn secondary small" disabled={save.busy}
      onClick={() => setDraft({ ...draft, lines: [...draft.lines, {
        id: crypto.randomUUID(), itemType: 'STANDARD', materialId: '', quantity: '', uom: '', spec: '', document: '',
      }] })}><Plus size={15} /> Add item</button></div>}
    {editing && <Feedback action={save} />}
    {canSubmit && <form className="form-stack subform" noValidate onSubmit={(event) => {
      const data = formData(event);
      if (editing || stockBlocked || invalidMaterials || conversion.busy || !accuracyConfirmed || (needsCoverage && !extraConfirmed)) return;
      const payload = validate(submitPrSchema, { is_urgent: !returned && urgent, urgency_reason: value(data, 'urgency_reason'),
        confirm_additional_need: needsCoverage && extraConfirmed });
      if (payload) {
        lastSubmittedDetail.current = detail;
        void submission.submit<PRSubmission>(`/purchase-requests/${pr.pr_id}/submit`, payload,
          (result) => returned ? 'Purchase request resubmitted to ODM.'
            : result.routed_to === 'PURCHASING' ? 'Purchase request sent to Purchasing for approval.' : 'Purchase request sent to ODM.',
          onSubmitted);
      }
    }}>
      {!returned && !editing && <>
        <label className="check"><input type="checkbox" checked={urgent} disabled={stockBlocked}
          onChange={(event) => { setUrgent(event.target.checked); setConfirmation(''); }} /> Urgent request</label>
        <p className={urgent ? 'notice warning' : 'text-xs text-slate-600'}>
          {urgent ? 'Urgent requests bypass ODM and go directly to Purchasing for approval.'
            : 'Standard requests go to ODM for review before Purchasing.'}
        </p>
        {urgent && <Field label="Urgency justification" error={errors.urgency_reason}>
          <textarea name="urgency_reason" rows={2} defaultValue={pr.urgency_reason ?? ''} disabled={stockBlocked} />
        </Field>}
      </>}
      {returned && <p className="text-xs text-slate-600">This revision goes back to ODM for review.</p>}
      {stockBlocked && <div className="notice info" role="status">
        <div><strong>{stockRedirectMessage}</strong>
          {coveredCount > 0 && !allStocked && <p>Keep only stocked catalog items to convert this request, or remove the stocked items to resubmit the rest.</p>}
        </div>
      </div>}
      <label className="check"><input type="checkbox" checked={accuracyConfirmed} disabled={editing || stockBlocked}
        onChange={(event) => setConfirmation(event.target.checked ? detail.edit_token : '')} />
        {!returned && urgent ? 'I confirm the request details are accurate and this request should go directly to Purchasing.'
          : 'I confirm item quantities, specifications, and needed-by date are accurate.'}
      </label>
      {needsCoverage && <>
        {detail.open_coverage.length > 0 && <p className="text-xs text-slate-600">
          Open coverage · {detail.open_coverage.map(({ reference }) => reference).join(', ')}
        </p>}
        <label className="check"><input type="checkbox" checked={extraConfirmed} disabled={editing || stockBlocked}
          onChange={(event) => setExtraConfirmed(event.target.checked)} />
          Confirm this is an additional operational requirement beyond existing open coverage.
        </label>
      </>}
      <div className="actions">
        <span title={editing ? `Save or cancel your edits before submitting to ${!returned && urgent ? 'Purchasing' : 'ODM'}` : undefined}>
          <button type="submit" className={cn('btn rounded-lg! px-5! py-2.5! font-semibold',
            stockBlocked ? 'bg-slate-200 text-slate-400 opacity-60! cursor-not-allowed!' : 'bg-emerald-600 text-white hover:bg-emerald-700')}
            disabled={editing || stockBlocked || invalidMaterials || !accuracyConfirmed || (needsCoverage && !extraConfirmed) || submission.busy || conversion.busy}>
            {returned ? 'Resubmit to ODM' : urgent ? 'Submit Directly to Purchasing' : 'Submit to ODM'} <ArrowRight size={16} />
          </button>
        </span>
        {stockBlocked && stockIssueButton}
      </div>
    </form>}
    {canDecide && <DecisionForm action={submission} endpoint={`/purchase-requests/${pr.pr_id}/decision`} returnLabel="Return to Requestor" />}
    {!stockRedirect && <Feedback action={submission} />}
    {canResumeIssue && <div className="actions">{stockIssueButton}</div>}
    <Feedback action={conversion} />
  </div>;
}
