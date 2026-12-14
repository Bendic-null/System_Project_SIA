import { DocumentLink } from '../components/DocumentLink';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { z } from 'zod';
import { ApiError } from '../api/client';
import { cn, CostCenterPill, Disclosure, Feedback, Field, Panel, Status, Table, display, formData, qty, shortDate, useFormValidation, value } from '../components/ui';
import type { ViewProps } from '../components/ui';
import { WorkspaceQueue } from '../components/WorkspacePaginationBar';
import { useAsyncWorkspaceTable } from '../hooks/useAsyncWorkspaceTable';
import { useAction, useWorkflowGuard } from '../hooks/useWorkflowGuard';
import { inventoryTabOf, navigateInventoryTab, useWorkspaceLocation } from '../hooks/workspaceLocation';
import type { Balance, Issue, Replenishment } from '../types/workflow';
import { tables } from '../types/workspaceTables';
import { decimal, documentUrl, nonnegativeInteger, optionalUrl, quantity, uuid } from '../validation/workflowSchemas';
import type { IssuePrefill } from './Requisition';

const issueSchema = z.object({ requestor_id: z.union([z.literal(''), uuid]),
  lines: z.array(z.object({ material_id: uuid, requested_qty: quantity })).min(1) });
const disputeSchema = z.object({ issue_line_id: uuid, dispute_type: z.enum(['SHORTAGE', 'DAMAGE']),
  discrepancy_qty: quantity, evidence_url: documentUrl });
const replenishmentSchema = z.object({ material_id: uuid, verified_physical_qty: decimal,
  avg_lead_time_days: z.union([z.literal('').transform(() => undefined), nonnegativeInteger]) });
const leadSchema = z.object({ assigned_requestor_id: uuid, cost_center_id: uuid, food_safety_doc_url: optionalUrl.optional() });

function IssueForm({ prefill, ...props }: ViewProps & { prefill?: IssuePrefill }) {
  const { api, site, workspace, user, catalog } = props;
  const [lines, setLines] = useState(() => (prefill?.lines.length ? prefill.lines : [{ materialId: '', quantity: '' }])
    .map((line) => ({ ...line, id: crypto.randomUUID() })));
  const [linkedRequest, setLinkedRequest] = useState(prefill?.linkedRequest);
  const issueForm = useRef<HTMLFormElement>(null);
  const action = useAction(api);
  const { errors, validate } = useFormValidation();
  const shortfalls = action.error instanceof ApiError && !Array.isArray(action.error.detail) ? action.error.detail.shortfalls : undefined;
  const lineCenters = lines.map(({ materialId }) => {
    const item = catalog.find((entry) => entry.material_id === materialId);
    if (!item) return undefined;
    return item.default_cost_center_code && item.default_cost_center_name
      ? { code: item.default_cost_center_code, department_name: item.default_cost_center_name }
      : site.cost_centers[0];
  });
  const linkedCenter = site.cost_centers.find((center) => center.cost_center_id === linkedRequest?.costCenterId);
  const firstCenter = lineCenters[0];
  useEffect(() => {
    if (!prefill) return;
    issueForm.current?.scrollIntoView({ block: 'center' });
    issueForm.current?.focus({ preventScroll: true });
  }, [prefill]);
  return <Panel title="Request a stock issue" blurb={linkedRequest ? 'Reserve the items and quantities saved on the linked purchase request.' : 'Reserve material from eligible batches and generate a digital material issue slip.'}>
    <form ref={issueForm} tabIndex={prefill ? -1 : undefined} className="panel-body form-stack" noValidate onSubmit={(event) => {
      const data = formData(event);
      const body = validate(issueSchema, { requestor_id: value(data, 'requestor_id'),
        lines: lines.map((line) => ({ material_id: line.materialId, requested_qty: line.quantity })) });
      if (!body) return;
      const form = event.currentTarget;
      void action.submit<{ mis_number: string }>('/stock-issues', { ...body, site_id: site.site_id,
        requestor_id: body.requestor_id || null, pr_id: linkedRequest?.id, cost_center_id: linkedRequest?.costCenterId },
        (result) => `${result.mis_number} is ready to pick.`,
        () => { form.reset(); setLines([{ id: crypto.randomUUID(), materialId: '', quantity: '' }]); setLinkedRequest(undefined); });
    }}>
      {user.role === 'STOCKROOM' && <Field label="Requestor" error={errors.requestor_id}><select name="requestor_id"
          defaultValue={workspace.users.filter((entry) => entry.role === 'REQUESTOR').length === 1 ? workspace.users.find((entry) => entry.role === 'REQUESTOR')?.user_id : ''}>
          <option value="">Select requestor</option>{workspace.users.filter((entry) => entry.role === 'REQUESTOR').map((entry) =>
            <option value={entry.user_id} key={entry.user_id}>{entry.full_name}</option>)}
      </select></Field>}
      {lines.map((line, index) => {
        const center = lineCenters[index];
        return <div className="grid gap-1.5" key={line.id}>
          <div className="issue-line">
            <Field label="Material" error={errors[`lines.${index}.material_id`]}><select value={line.materialId} disabled={Boolean(linkedRequest)} onChange={(event) => {
              setLines((old) => old.map((entry) => entry.id === line.id ? { ...entry, materialId: event.target.value } : entry));
            }}><option value="">Select material</option>{catalog.map((item) => <option value={item.material_id} key={item.material_id}>{item.name} · {qty(item.available_qty)} {item.uom} available</option>)}</select></Field>
            <Field label="Quantity" error={errors[`lines.${index}.requested_qty`]}><input value={line.quantity} type="number" step=".001" min=".001"
              readOnly={Boolean(linkedRequest)} onChange={(event) => {
              setLines((old) => old.map((entry) => entry.id === line.id ? { ...entry, quantity: event.target.value } : entry));
            }} /></Field>
            {lines.length > 1 && !linkedRequest && <button type="button" className="icon-btn destructive" aria-label={`Remove stock issue line ${index + 1}`}
              onClick={() => setLines((old) => old.filter((entry) => entry.id !== line.id))}><Trash2 size={16} /></button>}
          </div>
          {center && <CostCenterPill center={center} />}
        </div>;
      })}
      {linkedCenter && linkedCenter.code !== firstCenter?.code && <p className="text-xs text-slate-600">
        This issue inherits {linkedCenter.code} from the linked purchase request.
      </p>}
      {!linkedRequest && firstCenter && lineCenters.some((center) => center && center.code !== firstCenter.code)
        && <p className="text-xs text-slate-600">This issue will use {firstCenter.code} from the first material.</p>}
      <div className="actions"><button className="btn primary" disabled={action.busy}>Reserve and create MIS</button>
        {!linkedRequest && <button type="button" className="btn secondary" onClick={() => {
          setLines((old) => [...old, { id: crypto.randomUUID(), materialId: '', quantity: '' }]);
        }}><Plus size={16} /> Add material</button>}</div>
      <Feedback action={action} />
      {shortfalls && <Table headings={['Material', 'Requested', 'Unreserved', 'Eligible lots', 'Shortfall']}>{shortfalls.map((line) => <tr key={line.material_id}>
        <td>{catalog.find((item) => item.material_id === line.material_id)?.name ?? line.material_id}</td>
        <td>{qty(line.requested_qty)}</td><td>{qty(line.unreserved_qty)}</td><td>{qty(line.eligible_batch_qty)}</td><td>{qty(line.shortfall_qty)}</td>
      </tr>)}</Table>}
    </form>
  </Panel>;
}

function PickForm({ issue, catalog, api }: ViewProps & { issue: Issue }) {
  const action = useAction(api);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [reasonError, setReasonError] = useState('');
  const lines = issue.stock_issue_lines.flatMap((line) =>
    overrides[line.issue_line_id] && overrides[line.issue_line_id] !== line.batch_id
      ? [{ issue_line_id: line.issue_line_id, picked_batch_id: overrides[line.issue_line_id] }] : []);
  return <form className="form-stack subform" noValidate onSubmit={(event) => {
    const data = formData(event);
    const reason = value(data, 'reason').trim();
    if (lines.length && reason.length < 10) { setReasonError('Enter an override reason of at least 10 characters.'); return; }
    setReasonError('');
    void action.submit<{ low_stock_items: { material_id: string; net_available: string | number }[] }>(
      `/stock-issues/${issue.issue_id}/confirm-issue`, { lines, batch_override_reason: reason || null },
      (result) => result.low_stock_items.length
        ? `Issue confirmed. Reorder point reached for ${result.low_stock_items.map((item) =>
          catalog.find((material) => material.material_id === item.material_id)?.name ?? 'an issued material').join(', ')}.`
        : 'Issue confirmed and awaiting acknowledgment.');
  }}>
    <h3>Confirm batch picks</h3>
    <div className="field-grid">
      {issue.stock_issue_lines.map((line) => <Field key={line.issue_line_id} label={`${line.material_name} · ${qty(line.requested_qty)} ${line.uom}`}>
        <select value={overrides[line.issue_line_id] ?? ''} onChange={(event) => setOverrides((old) => ({ ...old, [line.issue_line_id]: event.target.value }))}>
          <option value="">Allocated lot · {line.batch_lot_no ?? 'No lot'}</option>
          {line.pickable_batches.map((batch) =>
            <option key={batch.batch_id} value={batch.batch_id}>{batch.batch_lot_no} · {qty(batch.remaining_qty)} remaining</option>)}
        </select>
      </Field>)}
    </div>
    {lines.length > 0 && <Field label="Batch override reason" error={reasonError}><textarea name="reason" rows={2} /></Field>}
    <div className="actions"><button className="btn primary" disabled={action.busy}>Confirm issue</button></div>
    <Feedback action={action} />
  </form>;
}

function AcknowledgeForm({ issue, api }: ViewProps & { issue: Issue }) {
  const action = useAction(api);
  const { errors, validate } = useFormValidation();
  const hasDispute = issue.issue_disputes.some((dispute) => dispute.status !== 'CLOSED');
  return <div className="subform form-stack">
    {hasDispute ? <p className="notice warning">Acknowledgment is on hold while a dispute is open.</p> :
      <div className="actions"><button className="btn primary" disabled={action.busy} onClick={() =>
        void action.submit(`/stock-issues/${issue.issue_id}/acknowledge`, {}, 'Stock issue acknowledged.')}>Acknowledge issue</button></div>}
    <details className="nested-details">
      <summary>Report a shortage or damage</summary>
      <form className="form-stack" noValidate onSubmit={(event) => {
        const body = validate(disputeSchema, Object.fromEntries(formData(event)));
        if (body) void action.submit(`/stock-issues/${issue.issue_id}/disputes`, body, 'Dispute opened. Acknowledgment is on hold.');
      }}>
        <div className="field-grid">
          <Field label="Issue line" error={errors.issue_line_id}><select name="issue_line_id"><option value="">Select item and lot</option>
            {issue.stock_issue_lines.map((line) => <option value={line.issue_line_id} key={line.issue_line_id}>{line.material_name} · {line.batch_lot_no} · {qty(line.issued_qty)} {line.uom}</option>)}
          </select></Field>
          <Field label="Dispute type"><select name="dispute_type"><option value="SHORTAGE">Shortage</option><option value="DAMAGE">Damage</option></select></Field>
          <Field label="Affected quantity" error={errors.discrepancy_qty}><input name="discrepancy_qty" type="number" min=".001" step=".001" /></Field>
          <Field label="Evidence URL" error={errors.evidence_url}><input name="evidence_url" type="url" placeholder="https://" /></Field>
        </div>
        <div className="actions"><button className="btn secondary" disabled={action.busy}>Open dispute</button></div>
      </form>
    </details>
    <Feedback action={action} />
  </div>;
}


function ReplenishmentForm({ api, site, catalog }: ViewProps) {
  const [materialId, setMaterialId] = useState('');
  const material = catalog.find((item) => item.material_id === materialId);
  const action = useAction(api);
  const { errors, validate } = useFormValidation();
  return <form className="panel-body form-stack border-b border-slate-200" noValidate onSubmit={(event) => {
      const data = formData(event);
      const body = validate(replenishmentSchema, { ...Object.fromEntries(data), material_id: materialId });
      if (body) void action.submit<{ suggested_qty: string }>('/replenishments/calculate-and-draft',
        { ...body, site_id: site.site_id }, (result) => `Draft created for ${qty(result.suggested_qty)} ${material?.uom ?? ''}.`);
    }}>
      <h3 className="font-semibold">Calculate replenishment</h3>
      <div className="field-grid">
        <Field label="Material" error={errors.material_id}><select value={materialId} onChange={(event) => setMaterialId(event.target.value)}>
          <option value="">Select material</option>{catalog.map((item) => <option value={item.material_id} key={item.material_id}>{item.name}</option>)}
        </select></Field>
        <Field label="Verified physical quantity" error={errors.verified_physical_qty} hint={material ? `System balance is ${qty(material.physical_qty)} ${material.uom}.` : undefined}>
          <input name="verified_physical_qty" type="number" min="0" step=".001" />
        </Field>
        <Field label="Lead time in days" error={errors.avg_lead_time_days} hint="Leave blank to use average quoted lead time from dispatched orders.">
          <input name="avg_lead_time_days" type="number" min="0" step="1" /></Field>
      </div>
      <div className="actions"><button className="btn primary" disabled={action.busy}>Calculate and draft</button></div>
      <Feedback action={action} />
    </form>;
}

function ReplenishmentRecord({ draft, ...props }: ViewProps & { draft: Replenishment }) {
  const { api, site, user, workspace, catalog } = props;
  const { canAct } = useWorkflowGuard(user);
  const action = useAction(api);
  const { errors, validate, setErrors } = useFormValidation();
  const canApprove = canAct({ roles: ['STOCKROOM'], status: draft.status, statuses: ['PENDING_LEAD'] });
  const requiresDoc = catalog.find((item) => item.material_id === draft.material_id)?.requires_food_safety;
  const requestors = workspace.users.filter((entry) => entry.role === 'REQUESTOR');
  return <Disclosure title={draft.material_name} subtitle={draft.pr_number ? `Linked to ${draft.pr_number}`
    : draft.suggested_qty == null ? 'Physical count review' : `${qty(draft.suggested_qty)} ${draft.uom} suggested`} state={draft.status}>
    <div className="form-stack">
      {draft.reason && <div className="notice warning">{draft.reason}</div>}
      {draft.calculation && <dl className="calc-grid">{Object.entries(draft.calculation).map(([label, amount]) =>
        <div key={label}><dt>{display(label)}</dt><dd>{qty(amount)}</dd></div>)}</dl>}
      {canApprove && Number(draft.suggested_qty) > 0 && <form className="form-stack subform" noValidate onSubmit={(event) => {
        const body = validate(leadSchema, Object.fromEntries(formData(event)));
        if (requiresDoc && body && !body.food_safety_doc_url) { setErrors({ food_safety_doc_url: 'Provide the supporting food safety document.' }); return; }
        if (body) void action.submit<{ pr_number: string }>(`/replenishments/${draft.replenishment_id}/decision`,
          { ...body, decision: 'APPROVE' }, (result) => `${result.pr_number} created as a draft.`);
      }}>
        <h3>Create replenishment PR</h3>
        <div className="field-grid">
          <Field label="Assign to requestor" error={errors.assigned_requestor_id}><select name="assigned_requestor_id"
            defaultValue={requestors.length === 1 ? requestors[0].user_id : ''}>
            <option value="">Select requestor</option>{requestors.map((entry) => <option key={entry.user_id} value={entry.user_id}>{entry.full_name}</option>)}
          </select></Field>
          <Field label="Cost center" error={errors.cost_center_id}><select name="cost_center_id"
            defaultValue={site.cost_centers.length === 1 ? site.cost_centers[0].cost_center_id : ''}>
            <option value="">Select cost center</option>{site.cost_centers.map((center) => <option key={center.cost_center_id} value={center.cost_center_id}>{center.code} · {center.department_name}</option>)}
          </select></Field>
          {requiresDoc && <Field label="Food safety document URL" error={errors.food_safety_doc_url}>
            <input name="food_safety_doc_url" type="url" placeholder="https://" />
          </Field>}
        </div>
        <div className="actions"><button className="btn primary" disabled={action.busy}>Approve and create PR</button></div>
      </form>}
      {canApprove && Number(draft.suggested_qty) === 0 && <p>This count and demand calculation did not produce a reorder quantity.</p>}
      <Feedback action={action} />
    </div>
  </Disclosure>;
}

function StockBalances({ site, api, revision }: ViewProps) {
  const balances = useAsyncWorkspaceTable<Balance>(api, tables.balances, site.site_id, revision);
  return <Panel title="Site stock balances" blurb="Inspect available quantities and lot expiry for this site.">
      <WorkspaceQueue table={balances} config={tables.balances} placeholder="Item name or code">
        <div className="records">{balances.items.map((balance) => <Disclosure
        key={balance.balance_id} title={balance.material_name}
        subtitle={`${balance.item_code} · ${balance.tracking_method} · ${qty(balance.net_available)} ${balance.uom} available`}
        state={balance.status}>
        <div className="form-stack">
          <p>{qty(balance.physical_qty)} physical · {qty(balance.reserved_qty)} reserved · {qty(balance.quarantine_qty ?? 0)} quarantined · {qty(balance.reorder_point)} reorder point · {qty(balance.safety_stock)} safety stock</p>
          {balance.stock_batches.length ? <Table headings={['Lot', 'Bin', 'Remaining', 'Expiry']}>{balance.stock_batches.map((batch) =>
            <tr key={batch.batch_id}><td className="mono">{batch.batch_lot_no}</td><td>{batch.bin_location ?? '—'}</td>
              <td>{qty(batch.remaining_qty)}</td><td>{shortDate(batch.expiry_date)} {batch.expired && <Status value="EXPIRED" />}</td></tr>)}</Table>
            : <p>No stock batches have been received for this item.</p>}
        </div>
        </Disclosure>)}</div>
      </WorkspaceQueue>
    </Panel>;
}

function IssueQueue(props: ViewProps) {
  const { site, user, api, revision } = props;
  const { canAct } = useWorkflowGuard(user);
  const issues = useAsyncWorkspaceTable<Issue>(api, tables.issues, site.site_id, revision);
  return <Panel title="Material issue slips" blurb="Review reservations, confirm picks, or acknowledge issued materials.">
      <WorkspaceQueue table={issues} config={tables.issues} placeholder="MIS, item, requestor, or cost center">
        <div className="records">{issues.items.map((issue) => <Disclosure key={issue.issue_id}
        title={issue.mis_number} subtitle={[issue.requestor_name, issue.cost_center_code, issue.cost_center_name].filter(Boolean).join(' · ')}
        state={issue.status}>
        <div className="form-stack">
          <Table headings={['Item', 'Lot', 'Requested', 'Issued']}>{issue.stock_issue_lines.map((line) => <tr key={line.issue_line_id}>
            <td>{line.material_name}</td><td className="mono">{line.batch_lot_no ?? '—'}</td>
            <td>{qty(line.requested_qty)} {line.uom}</td><td>{qty(line.issued_qty)}</td>
          </tr>)}</Table>
          {issue.issue_disputes.map((dispute) => <div key={dispute.dispute_id} className="notice warning">
            <span>{display(dispute.dispute_type)} · {qty(dispute.discrepancy_qty)} affected</span><Status value={dispute.status} />
            {/^https?:\/\//i.test(dispute.evidence_url) && <DocumentLink href={dispute.evidence_url}>Evidence</DocumentLink>}
          </div>)}
          {canAct({ roles: ['STOCKROOM'], status: issue.status, statuses: ['READY_TO_PICK'] }) && <PickForm {...props} issue={issue} />}
          {canAct({ roles: ['REQUESTOR'], status: issue.status, statuses: ['ISSUED_PENDING_ACK', 'DISPUTED'], owner: issue.requestor_id }) &&
            <AcknowledgeForm {...props} issue={issue} />}
        </div>
        </Disclosure>)}</div>
      </WorkspaceQueue>
    </Panel>;
}

function ReplenishmentDrafts(props: ViewProps) {
  const { site, user, api, revision } = props;
  const drafts = useAsyncWorkspaceTable<Replenishment>(api, tables.replenishments, site.site_id, revision);
  return <Panel title="Replenishment drafts" blurb="Review verified counts, reorder calculations, and linked purchase requests.">
      {user.role === 'STOCKROOM' && <ReplenishmentForm {...props} />}
      <WorkspaceQueue table={drafts} config={tables.replenishments} placeholder="Item name, code, or linked PR">
        <div className="records">{drafts.items.map((draft) => <ReplenishmentRecord {...props} draft={draft} key={draft.replenishment_id} />)}</div>
      </WorkspaceQueue>
    </Panel>;
}

const allInventoryTabs = [
  { id: 'balances', label: 'Site stock balances' },
  { id: 'issues', label: 'Stock issue & MIS' },
  { id: 'replenishments', label: 'Replenishment drafts' },
] as const;

export default function Inventory({ prefill, ...props }: ViewProps & { prefill?: IssuePrefill }) {
  const activeTab = inventoryTabOf(new URLSearchParams(useWorkspaceLocation()));
  const { canAct, canView } = useWorkflowGuard(props.user);
  const inventoryTabs = allInventoryTabs.filter(({ id }) => canView('inventory', id));
  const canRequest = canAct({ roles: ['REQUESTOR', 'STOCKROOM'] });

  function handleTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = inventoryTabs.length - 1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? last
      : event.key === 'ArrowLeft' ? (index + last) % inventoryTabs.length
      : event.key === 'ArrowRight' ? (index + 1) % inventoryTabs.length : undefined;
    if (next === undefined) return;
    event.preventDefault();
    navigateInventoryTab(inventoryTabs[next].id);
    document.getElementById(`inventory-tab-${inventoryTabs[next].id}`)?.focus();
  }

  return <div>
    <div role="tablist" aria-label="Inventory views" className="mb-6 flex items-center gap-2 overflow-x-auto border-b border-slate-200">
      {inventoryTabs.map(({ id, label }, index) => <button key={id} id={`inventory-tab-${id}`} type="button"
        role="tab" aria-selected={activeTab === id} aria-controls={`inventory-panel-${id}`} tabIndex={activeTab === id ? 0 : -1}
        className={cn('shrink-0 border-b-2 px-3 py-3 text-sm transition-colors',
          activeTab === id ? 'border-sky-600 font-semibold text-sky-700' : 'border-transparent text-slate-600 hover:text-slate-900')}
        onClick={() => navigateInventoryTab(id)} onKeyDown={(event) => handleTabKey(event, index)}>{label}</button>)}
    </div>
    {canView('inventory', 'balances') && <section role="tabpanel" id="inventory-panel-balances" aria-labelledby="inventory-tab-balances" hidden={activeTab !== 'balances'}>
      {activeTab === 'balances' && <StockBalances {...props} />}
    </section>}
    {canView('inventory', 'issues') && <section role="tabpanel" id="inventory-panel-issues" aria-labelledby="inventory-tab-issues" hidden={activeTab !== 'issues'}>
      <div className={cn('grid items-start gap-6', canRequest && 'xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]')}>
        {canRequest && <IssueForm {...props} prefill={prefill} />}
        {activeTab === 'issues' && <IssueQueue {...props} />}
      </div>
    </section>}
    {canView('inventory', 'replenishments') && <section role="tabpanel" id="inventory-panel-replenishments" aria-labelledby="inventory-tab-replenishments" hidden={activeTab !== 'replenishments'}>
      {activeTab === 'replenishments' && <ReplenishmentDrafts {...props} />}
    </section>}
  </div>;
}
