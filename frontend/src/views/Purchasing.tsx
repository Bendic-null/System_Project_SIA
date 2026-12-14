import { useRef, useState, type RefObject } from 'react';
import { LockKeyhole, Plus } from 'lucide-react';
import { z } from 'zod';
import { ApiError } from '../api/client';
import { DecisionForm, Disclosure, Empty, Feedback, Field, Panel, Table, formData, money, qty, shortDate, useFormValidation, value } from '../components/ui';
import type { ViewProps } from '../components/ui';
import WorkspaceTabs from '../components/WorkspaceTabs';
import { WorkspaceQueue } from '../components/WorkspacePaginationBar';
import { useAsyncWorkspaceTable } from '../hooks/useAsyncWorkspaceTable';
import { navigatePurchasingTab, purchasingTabOf, useWorkspaceLocation } from '../hooks/workspaceLocation';
import { useAction, useWorkflowGuard } from '../hooks/useWorkflowGuard';
import { useWorkspaceResource } from '../hooks/useWorkspace';
import type { PO, PR, PRLine, RFQ, SupplierRequirements } from '../types/workflow';
import { tables } from '../types/workspaceTables';
import { formatNeededBy } from '../validation/neededBy';
import { documentUrl, localDate, nonnegativeInteger, price, requiredText, uuid } from '../validation/workflowSchemas';
import SourcingQuantities, { maximum, quantitySchema, quantityTotal, rememberAmounts, useSourcingLines } from './SourcingQuantities';
import LiveSuppliers, { suppliesRequest } from './LiveSuppliers';

const rfqSchema = z.object({ pr_id: uuid, bid_deadline: z.string().min(1, 'Set the supplier bid deadline.') });
const quoteSchema = z.object({
  supplier_id: uuid, unit_price: price(4), lead_time_days: nonnegativeInteger,
  warranty_terms: z.string().trim(),
});
const awardSchema = z.object({ quote_id: uuid, selection_rationale: z.string().trim().min(20, 'Enter at least 20 characters.') });
const waiverSchema = z.object({ waiver_reason: requiredText, waiver_doc_url: documentUrl });
const supplierMismatchMessage = 'Supplier must cover all requested materials and cost centers.';

type Candidate = Pick<PR, 'pr_id' | 'pr_number' | 'purpose'> & SupplierRequirements;
type CreatedRfq = Pick<RFQ, 'rfq_id' | 'rfq_number'>;
interface QuoteSelection {
  supplierId: string;
  onSupplierChange: (id: string) => void;
  quantityRef: RefObject<HTMLInputElement | null>;
}

interface UrgentPurchaseRequest extends PR {
  urgency_reason: string | null;
  lines: Pick<PRLine, 'pr_line_id' | 'material_name' | 'spec_description' | 'requested_qty' | 'uom'>[];
}

function UrgentRequests({ api, site, revision, user }: ViewProps) {
  const queue = useAsyncWorkspaceTable<UrgentPurchaseRequest>(api, tables.urgentRequests, site.site_id, revision);
  const action = useAction(api);
  return <Panel title="Urgent Requests for Purchasing Approval" blurb="Review urgent requests to release approved items for an RFQ.">
    <WorkspaceQueue table={queue} config={tables.urgentRequests} placeholder="PR number, purpose, or item">
      <div className="records">{queue.items.map((request) => <Disclosure key={request.pr_id} title={request.pr_number}
        subtitle={`${request.requestor_name} · Needed by ${formatNeededBy(request.needed_by_date)}`} state={request.status}>
        <div className="form-stack">
          <p>{request.purpose}</p>
          {request.urgency_reason && <p className="notice warning"><strong>Urgent</strong> {request.urgency_reason}</p>}
          <Table headings={['Item', 'Requested quantity']}>{request.lines.map((line) => <tr key={line.pr_line_id}>
            <td>{line.material_name ?? line.spec_description ?? '—'}</td><td>{qty(line.requested_qty)} {line.uom}</td>
          </tr>)}</Table>
          {user.role === 'PROCUREMENT_SPEC' && request.requestor_id !== user.user_id && <DecisionForm action={action}
            endpoint={`/purchase-requests/${request.pr_id}/purchasing-decision`} approveLabel="Approve for RFQ" />}
        </div>
      </Disclosure>)}</div>
    </WorkspaceQueue>
    {(action.error || action.success) && <div className="panel-body"><Feedback action={action} /></div>}
  </Panel>;
}

function RfqCreate({ api, catalog, candidates, prId, onSelect, onCreated }: ViewProps & {
  candidates: ReturnType<typeof useWorkspaceResource<{ items: Candidate[] }>>;
  prId: string;
  onSelect: (id: string) => void;
  onCreated: (rfq: CreatedRfq) => void;
}) {
  const action = useAction(api);
  const { errors, validate, setErrors } = useFormValidation();
  const { lines, message } = useSourcingLines(api, prId);
  const { data, error } = candidates;
  const eligible = data?.items ?? [];
  const materials = new Map(catalog.map((item) => [item.material_id, item.name]));
  return <Panel title="Create RFQ" blurb="Start a quotation round from an approved purchase request.">
    {eligible.length ? <form className="panel-body form-stack" noValidate onSubmit={(event) => {
      const data = formData(event);
      const body = validate(rfqSchema.extend({ amounts: quantitySchema(lines) }), {
        pr_id: value(data, 'pr_id'), bid_deadline: value(data, 'bid_deadline'), amounts: data.getAll('quoted_qty'),
      });
      if (body && !Number.isNaN(new Date(body.bid_deadline).getTime())) {
        const { amounts, ...request } = body;
        const form = event.currentTarget;
        void action.submit<CreatedRfq>('/rfqs', request, (result) => `${result.rfq_number} opened.`, (created) => {
          form.reset();
          rememberAmounts(created.rfq_id, lines, amounts);
          onCreated(created);
        });
      }
    }}>
      <div className="field-grid">
        <Field label="Approved purchase request" error={errors.pr_id}>
          <select name="pr_id" value={prId} disabled={action.busy} onChange={(event) => {
            action.clearFeedback();
            setErrors({});
            onSelect(event.target.value);
          }}>
            <option value="">Select request</option>
            {eligible.map((pr) => <option key={pr.pr_id} value={pr.pr_id}>
              {[pr.pr_number, ...pr.requested_material_ids.map((id) => materials.get(id)), pr.purpose].filter(Boolean).join(' · ')}
            </option>)}
          </select>
        </Field>
        <Field label="Bid deadline" error={errors.bid_deadline}><input type="datetime-local" name="bid_deadline" defaultValue={localDate(3) + 'T17:00'} /></Field>
        {prId && <SourcingQuantities key={prId} lines={lines} label="Quantity" errors={errors} />}
      </div>
      {prId && message && <p role="status" className="text-sm text-slate-600">{message}</p>}
      {!!lines.length && <p className="text-xs text-slate-600">Adjusted quantities become the quote defaults in this browser tab. The approved PR stays unchanged.</p>}
      <div className="actions"><button className="btn primary" disabled={action.busy || !lines.length}><Plus size={17} /> Create RFQ</button></div>
      <Feedback action={action} />
    </form> : error ? <div className="panel-body"><div className="notice danger" role="alert">{error}</div></div>
      : <Empty>{data ? 'Approved purchase requests appear here when they are ready for an RFQ.' : 'Loading approved purchase requests…'}</Empty>}
    {!eligible.length && action.success && <div className="panel-body"><Feedback action={action} /></div>}
  </Panel>;
}

function QuoteForm({ rfq, api, workspace, supplierId, onSupplierChange, quantityRef, lines }:
  ViewProps & QuoteSelection & { rfq: RFQ; lines: PRLine[] }) {
  const action = useAction(api);
  const { errors, validate, setErrors } = useFormValidation();
  const [showUnmapped, setShowUnmapped] = useState(false);
  const quoted = new Set(rfq.quotations.map((quote) => quote.supplier_id));
  const suppliers = workspace.suppliers.filter((supplier) => supplier.is_approved_vendor && !quoted.has(supplier.supplier_id));
  const matching = suppliers.filter((supplier) => suppliesRequest(supplier, rfq));
  const options = rfq.waiver_approved && showUnmapped ? suppliers : matching;
  const mismatch = action.error instanceof ApiError && action.error.code === 'SUPPLIER_MATERIAL_MISMATCH';
  if (!suppliers.length) return <><p>All approved suppliers have submitted a quotation.</p><Feedback action={action} /></>;
  return <form className="form-stack subform" noValidate onSubmit={(event) => {
    const data = formData(event);
    const body = validate(quoteSchema.extend({ amounts: quantitySchema(lines) }), {
      ...Object.fromEntries(data), amounts: data.getAll('quoted_qty'),
    });
    if (body) {
      const supplier = suppliers.find((entry) => entry.supplier_id === body.supplier_id);
      if (!supplier || (!rfq.waiver_approved && !suppliesRequest(supplier, rfq))) {
        setErrors({ supplier_id: supplierMismatchMessage });
        return;
      }
      const form = event.currentTarget;
      const { amounts, ...request } = body;
      const quoted_qty = quantityTotal(amounts);
      if (quoted_qty > 999999999.999) {
        setErrors({ amounts: 'The quotation total exceeds the allowed quantity.' });
        return;
      }
      void action.submit<{ quote_id: string }>(`/rfqs/${rfq.rfq_id}/quotations`,
        { ...request, quoted_qty, currency: 'PHP', warranty_terms: body.warranty_terms || null },
        'Quotation logged.', (created) => {
          if (lines.length > 1) rememberAmounts(created.quote_id, lines, amounts);
          form.reset();
          onSupplierChange('');
        });
    }
  }}>
    <h3>Log a quotation</h3>
    {rfq.waiver_approved && matching.length < suppliers.length && <label className="check"><input type="checkbox" checked={showUnmapped}
      onChange={(event) => {
        setShowUnmapped(event.target.checked);
        if (!event.target.checked && !matching.some((s) => s.supplier_id === supplierId)) {
          onSupplierChange('');
        }
      }} /> Show non-matching suppliers under waiver</label>}
    {!options.length && <p className="text-sm text-slate-600">{rfq.waiver_approved
      ? 'Show non-matching suppliers to use the approved waiver.'
      : 'No remaining approved supplier covers all requested materials and cost centers.'}</p>}
    <div className="field-grid">
      <Field label="Supplier" error={errors.supplier_id ?? (mismatch ? supplierMismatchMessage : undefined)}>
        <select name="supplier_id" value={supplierId} onChange={(event) => {
          onSupplierChange(event.target.value);
          action.clearFeedback();
          setErrors((old) => ({ ...old, supplier_id: '' }));
        }}>
          <option value="">Select supplier</option>
          {options.map((item) => <option key={item.supplier_id} value={item.supplier_id}>
            {item.name}{!matching.includes(item) && ' · Waiver required'}
          </option>)}
        </select>
      </Field>
      <SourcingQuantities lines={lines} label="Quoted quantity" errors={errors} savedId={rfq.rfq_id} firstInput={quantityRef} />
      <Field label="Unit price" error={errors.unit_price}><input name="unit_price" type="number" min=".0001" step=".0001" /></Field>
      <div className="relative">
        <Field label="Currency">
          <input readOnly value="PHP (₱)" className="cursor-not-allowed bg-slate-100! text-slate-700!" />
        </Field>
        <LockKeyhole aria-hidden="true" size={15} className="pointer-events-none absolute right-3 top-9 text-slate-500" />
      </div>
      <Field label="Lead time in days" error={errors.lead_time_days}><input name="lead_time_days" type="number" min="0" step="1" /></Field>
      <Field label="Warranty terms"><input name="warranty_terms" /></Field>
    </div>
    {errors.amounts && <p role="alert" className="inline-error">{errors.amounts}</p>}
    <div className="actions"><button className="btn secondary" disabled={!options.length || action.busy}>Save quotation</button></div>
    {!mismatch && <Feedback action={action} />}
  </form>;
}

function AwardForm({ rfq, api, workspace, lines }: ViewProps & { rfq: RFQ; lines: PRLine[] }) {
  const [winner, setWinner] = useState('');
  const selected = rfq.quotations.find((quote) => quote.quote_id === winner);
  const partial = selected && Number(selected.quoted_qty) < quantityTotal(lines.map(maximum));
  const action = useAction(api);
  const { errors, validate, setErrors } = useFormValidation();
  const suppliers = new Set(rfq.quotations.map((quote) => quote.supplier_id)).size;
  const documentedWaiver = rfq.waiver_approved && !!rfq.waiver_reason && !!rfq.waiver_doc_url;
  const allowed = suppliers >= 3 || documentedWaiver;
  const approvedSuppliers = new Map(workspace.suppliers.map((supplier) => [supplier.supplier_id, supplier]));
  const eligibleQuotes = new Set(rfq.quotations.flatMap((quote) => {
    const supplier = approvedSuppliers.get(quote.supplier_id);
    return supplier?.is_approved_vendor && (rfq.waiver_approved || suppliesRequest(supplier, rfq)) ? [quote.quote_id] : [];
  }));
  const mismatch = action.error instanceof ApiError && action.error.code === 'SUPPLIER_MATERIAL_MISMATCH';
  return <form className="form-stack subform" noValidate onSubmit={(event) => {
    const data = formData(event);
    const body = validate(awardSchema, Object.fromEntries(data));
    if (!body) return;
    if (!eligibleQuotes.has(body.quote_id)) {
      setErrors({ quote_id: supplierMismatchMessage });
      return;
    }
    let orderLines;
    if (partial) {
      const allocation = validate(z.object({ amounts: quantitySchema(lines) }), { amounts: data.getAll('quoted_qty') });
      if (!allocation) return;
      if (quantityTotal(allocation.amounts) !== Number(selected.quoted_qty)) {
        setErrors({ amounts: 'Allocate the winning quotation quantity across the order lines.' });
        return;
      }
      orderLines = lines.map((line, i) => ({ pr_line_id: line.pr_line_id, ordered_qty: allocation.amounts[i] }));
    }
    if (allowed) void action.submit<{ po_number: string }>(`/rfqs/${rfq.rfq_id}/award`, { ...body, lines: orderLines },
      (result) => `Award recorded and ${result.po_number} created.`);
  }}>
    <h3>Award RFQ</h3>
    <div className={`notice ${allowed ? 'good' : 'warning'}`}>
      {suppliers} of 3 supplier quotations logged.
      {documentedWaiver ? ' Documented waiver approved.' : !allowed && ' Collect the remaining quotations or obtain a documented waiver.'}
    </div>
    <Field label="Winning quotation" error={errors.quote_id ?? (mismatch ? supplierMismatchMessage : undefined)}
      hint={eligibleQuotes.size < rfq.quotations.length ? supplierMismatchMessage : undefined}>
      <select name="quote_id" value={winner} onChange={(event) => {
        setWinner(event.target.value);
        action.clearFeedback();
        setErrors({});
      }}>
        <option value="">Select quote</option>
        {rfq.quotations.map((quote) => <option key={quote.quote_id} value={quote.quote_id} disabled={!eligibleQuotes.has(quote.quote_id)}>
          {quote.supplier_name} · {money(quote.unit_price, quote.currency)}{!eligibleQuotes.has(quote.quote_id) && ' · Ineligible supplier'}
        </option>)}
      </select>
    </Field>
    {partial && <>
      <p>Partial quote · Allocate {qty(selected.quoted_qty)} across the purchase order.</p>
      <div className="field-grid">
        <SourcingQuantities key={winner} lines={lines} label="Order quantity" errors={errors}
          savedId={winner} quoteTotal={Number(selected.quoted_qty)} />
      </div>
      {errors.amounts && <p role="alert" className="inline-error">{errors.amounts}</p>}
    </>}
    <Field label="Selection rationale" error={errors.selection_rationale}><textarea name="selection_rationale" rows={2} /></Field>
    <div className="actions"><button className="btn primary" disabled={!allowed || !eligibleQuotes.size || action.busy}>Award and draft PO</button></div>
    {!mismatch && <Feedback action={action} />}
  </form>;
}

function WaiverForm({ rfq, api }: ViewProps & { rfq: RFQ }) {
  const action = useAction(api);
  const { errors, validate } = useFormValidation();
  return <form className="form-stack subform" noValidate onSubmit={(event) => {
    const body = validate(waiverSchema, Object.fromEntries(formData(event)));
    if (body) void action.submit(`/rfqs/${rfq.rfq_id}/waiver`, body, 'Waiver approved and recorded.');
  }}>
    <h3>Approve three-quote waiver</h3>
    <Field label="Waiver reason" error={errors.waiver_reason}><textarea name="waiver_reason" rows={2} /></Field>
    <Field label="Waiver document URL" error={errors.waiver_doc_url}><input name="waiver_doc_url" type="url" placeholder="https://" /></Field>
    <div className="actions"><button className="btn secondary" disabled={action.busy}>Approve waiver</button></div>
    <Feedback action={action} />
  </form>;
}

function SourcingForms({ rfq, selection, ...props }: ViewProps & { rfq: RFQ; selection: QuoteSelection }) {
  const { lines, message } = useSourcingLines(props.api, rfq.pr_id);
  if (message) return <p role="status">{message}</p>;
  return <>
    <QuoteForm rfq={rfq} lines={lines} {...props} {...selection} />
    <AwardForm rfq={rfq} lines={lines} {...props} />
  </>;
}

function RfqRecord({ rfq, open, onToggle, selection, ...props }: ViewProps & {
  rfq: RFQ; open: boolean; onToggle: () => void; selection: QuoteSelection;
}) {
  const { canAct } = useWorkflowGuard(props.user);
  const currencies = new Set(rfq.quotations.map((quote) => quote.currency));
  const minPrice = Math.min(...rfq.quotations.map((quote) => Number(quote.unit_price)));
  const minTime = Math.min(...rfq.quotations.map((quote) => quote.lead_time_days));
  const gate = { status: rfq.status, statuses: ['OPEN', 'EVALUATION'] };
  const count = rfq.quotations.length;
  const items = props.catalog.filter((item) => rfq.requested_material_ids.includes(item.material_id));
  return <Disclosure open={open} onToggle={onToggle} title={rfq.rfq_number} state={rfq.status}
    subtitle={`${rfq.pr_number} · ${count} quote${count === 1 ? '' : 's'} · Bids due ${shortDate(rfq.bid_deadline)}`}>
    {open && <div className="form-stack min-w-0">
      {!!items.length && <p>{items.map((item) => item.name).join(' · ')}</p>}
      {rfq.quotations.length ? <Table headings={['Compare quotes', ...rfq.quotations.map((quote) => quote.supplier_name)]}>
        <tr><th scope="row">Unit price</th>{rfq.quotations.map((quote) => <td key={quote.quote_id}>
          {money(quote.unit_price, quote.currency)}
          <div className="tag-list">
            {currencies.size === 1 && Number(quote.unit_price) === minPrice && <span className="tag">Lowest price</span>}
            {quote.is_selected && <span className="tag">Selected</span>}
          </div>
        </td>)}</tr>
        <tr><th scope="row">Quantity</th>{rfq.quotations.map((quote) => <td key={quote.quote_id}>{qty(quote.quoted_qty)}</td>)}</tr>
        <tr><th scope="row">Lead time</th>{rfq.quotations.map((quote) => <td key={quote.quote_id}>
          {quote.lead_time_days} day{quote.lead_time_days === 1 ? '' : 's'}
          {quote.lead_time_days === minTime && <div><span className="tag">Fastest lead</span></div>}
        </td>)}</tr>
        <tr><th scope="row">Warranty</th>{rfq.quotations.map((quote) => <td key={quote.quote_id}>{quote.warranty_terms || '—'}</td>)}</tr>
      </Table> : <p>No supplier quotations have been logged.</p>}
      {currencies.size > 1 && <p>Quotations use different currencies. Compare converted prices before selecting a supplier.</p>}
      {rfq.waiver_approved && <div className="notice good">Waiver approved · {rfq.waiver_reason}</div>}
      {canAct({ roles: ['PROCUREMENT_SPEC'], ...gate }) && <SourcingForms rfq={rfq} selection={selection} {...props} />}
      {canAct({ roles: ['STRATEGIC_LEAD'], otherActor: rfq.specialist_id, ...gate }) && !rfq.waiver_approved && rfq.quotations.length < 3 && <WaiverForm rfq={rfq} {...props} />}
    </div>}
  </Disclosure>;
}

function PoRecord({ order, ...props }: ViewProps & { order: PO }) {
  const { canAct } = useWorkflowGuard(props.user);
  const action = useAction(props.api);
  return <Disclosure title={order.po_number} subtitle={<>
    {order.supplier_name} · {money(order.total_amount, order.currency)}{' '}
    {order.sap_sync_status === 'DEFERRED_PHASE_2' && <span className="tag">SAP Sync: Phase 2 Hold</span>}
  </>} state={order.status}>
    <div className="form-stack">
      <p>Purchase request <strong>{order.pr_number}</strong> · Expected delivery {shortDate(order.expected_delivery_date)}</p>
      {order.decision_reason && <div className="notice info">{order.decision_reason}</div>}
      <Table headings={['Item', 'Ordered', 'Accepted', 'Unit price']}>{order.po_lines.map((line) => <tr key={line.po_line_id}>
        <td>{line.item_description}</td><td>{qty(line.ordered_qty)} {line.uom}</td><td>{qty(line.received_qty)}</td><td>{money(line.unit_price, order.currency)}</td>
      </tr>)}</Table>
      {canAct({ roles: ['PROCUREMENT_SPEC'], status: order.status, statuses: ['DRAFT', 'RETURNED'] }) &&
        <div className="actions"><button className="btn primary" disabled={action.busy} onClick={() =>
          void action.submit(`/purchase-orders/${order.po_id}/submit`, {}, 'Purchase order sent to strategic lead.')}>Submit for approval</button></div>}
      {canAct({ roles: ['STRATEGIC_LEAD'], status: order.status, statuses: ['PENDING_APPROVAL'], otherActor: order.created_by }) &&
        <DecisionForm action={action} endpoint={`/purchase-orders/${order.po_id}/decision`} approveLabel="Approve and dispatch" />}
      <Feedback action={action} />
    </div>
  </Disclosure>;
}

const dispatchedOrders = { ...tables.orders, statuses: ['DISPATCHED', 'PARTIALLY_RECEIVED', 'FULLY_RECEIVED', 'CLOSED'] };

function PurchaseOrders(props: ViewProps) {
  const config = ['DCT', 'FINANCE'].includes(props.user.role) ? dispatchedOrders : tables.orders;
  const orders = useAsyncWorkspaceTable<PO>(props.api, config, props.site.site_id, props.revision);
  return <Panel title="Purchase Orders" blurb="Review line quantities and approval status.">
    <WorkspaceQueue table={orders} config={config} placeholder="PO, item, or supplier">
      <div className="records">{orders.items.map((order) => <PoRecord {...props} key={order.po_id} order={order} />)}</div>
    </WorkspaceQueue>
  </Panel>;
}

function RfqWorkspace(props: ViewProps) {
  const { api, site, user, revision, workspace } = props;
  const specialist = user.role === 'PROCUREMENT_SPEC';
  const rfqs = useAsyncWorkspaceTable<RFQ>(api, tables.rfqs, site.site_id, revision);
  const candidates = useWorkspaceResource<{ items: Candidate[] }>(api,
    specialist ? `/purchase-requests/rfq-candidates?site_id=${site.site_id}` : '', revision);
  const [selection, setSelection] = useState({ prId: '', rfqId: '', supplierId: '' });
  const quantityRef = useRef<HTMLInputElement>(null);
  const candidate = candidates.data?.items.find((item) => item.pr_id === selection.prId);
  const active = rfqs.items.find((rfq) => rfq.rfq_id === selection.rfqId);
  const canSelect = specialist && (candidate || (active && ['OPEN', 'EVALUATION'].includes(active.status)));

  function selectSupplier(supplierId: string) {
    setSelection((current) => current.rfqId === selection.rfqId ? { ...current, supplierId } : current);
  }

  return <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
    <div className="section-stack min-w-0 lg:col-span-8">
      {specialist && <RfqCreate {...props} candidates={candidates} prId={selection.prId}
        onSelect={(prId) => setSelection({ prId, rfqId: '', supplierId: '' })}
        onCreated={(result) => {
          rfqs.clearFilters();
          setSelection({ prId: '', rfqId: result.rfq_id, supplierId: selection.supplierId });
        }} />}
      <Panel title="Requests for Quotation" blurb="Open an RFQ to compare supplier pricing and lead times.">
        <WorkspaceQueue table={rfqs} config={tables.rfqs} placeholder="RFQ, item, or supplier">
          <div className="records">{rfqs.items.map((rfq) => <RfqRecord {...props} rfq={rfq} key={rfq.rfq_id}
            open={rfq === active} onToggle={() => setSelection({ prId: '', rfqId: rfq === active ? '' : rfq.rfq_id, supplierId: '' })}
            selection={{ supplierId: selection.supplierId, onSupplierChange: selectSupplier, quantityRef }} />)}</div>
        </WorkspaceQueue>
      </Panel>
    </div>
    <LiveSuppliers suppliers={workspace.suppliers} request={active ?? candidate} rfq={active} selectedId={selection.supplierId}
      onSelect={canSelect ? (id) => {
        selectSupplier(id);
        quantityRef.current?.focus();
      } : undefined} />
  </div>;
}

const purchasingTabs = [
  { id: 'urgent', label: 'Urgent Requests for Purchasing Approval', short: 'Urgent', view: UrgentRequests },
  { id: 'rfqs', label: 'Create RFQ & Requests for Quotation', short: 'RFQs', view: RfqWorkspace },
  { id: 'pos', label: 'Purchase Orders', short: 'Orders', view: PurchaseOrders },
] as const;

export default function Purchasing(props: ViewProps) {
  const active = purchasingTabOf(new URLSearchParams(useWorkspaceLocation()));
  const { canView } = useWorkflowGuard(props.user);
  const tabs = purchasingTabs.filter(({ id }) => canView('purchasing', id));
  if (tabs.length === 1 && tabs[0].id === 'pos') return <PurchaseOrders {...props} />;
  return <WorkspaceTabs department="purchasing" label="Purchasing views" tabs={tabs}
    active={active} onSelect={navigatePurchasingTab} viewProps={props} />;
}
