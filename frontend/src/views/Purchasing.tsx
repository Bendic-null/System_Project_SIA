import { useState } from 'react';
import { Plus } from 'lucide-react';
import { z } from 'zod';
import { ApiError } from '../api/client';
import { DecisionForm, Disclosure, Empty, Feedback, Field, Panel, Table, formData, money, qty, shortDate, useFormValidation, value } from '../components/ui';
import type { ViewProps } from '../components/ui';
import { WorkspaceQueue } from '../components/WorkspacePaginationBar';
import { useAsyncWorkspaceTable } from '../hooks/useAsyncWorkspaceTable';
import { useAction, useWorkflowGuard } from '../hooks/useWorkflowGuard';
import { useWorkspaceResource } from '../hooks/useWorkspace';
import type { PO, PR, PRLine, RFQ, Supplier } from '../types/workflow';
import { tables } from '../types/workspaceTables';
import { formatNeededBy } from '../validation/neededBy';
import { documentUrl, localDate, nonnegativeInteger, optionalUrl, price, quantity, requiredText, uuid } from '../validation/workflowSchemas';

const rfqSchema = z.object({ pr_id: uuid, bid_deadline: z.string().min(1, 'Set the supplier bid deadline.') });
const quoteSchema = z.object({
  supplier_id: uuid, unit_price: price(4), quoted_qty: quantity, lead_time_days: nonnegativeInteger,
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Enter a three-letter currency code.'),
  warranty_terms: z.string().trim(), quote_doc_url: optionalUrl,
});
const awardSchema = z.object({ quote_id: uuid, selection_rationale: z.string().trim().min(20, 'Enter at least 20 characters.') });
const waiverSchema = z.object({ waiver_reason: requiredText, waiver_doc_url: documentUrl });
const supplierMismatchMessage = 'Selected supplier does not supply the requested material(s) for this requisition.';

function suppliesRequest(supplier: Supplier, rfq: RFQ) {
  return rfq.requested_material_ids.every((materialId) => supplier.supplied_material_ids.includes(materialId));
}

interface UrgentPurchaseRequest extends PR {
  urgency_reason: string | null;
  lines: Pick<PRLine, 'pr_line_id' | 'material_name' | 'spec_description' | 'requested_qty' | 'uom'>[];
}

function UrgentRequests({ api, site, revision, user }: ViewProps) {
  const queue = useAsyncWorkspaceTable<UrgentPurchaseRequest>(api, tables.urgentRequests, site.site_id, revision);
  const action = useAction(api);
  return <Panel title="Urgent requests for Purchasing approval" blurb="Review urgent requests to release approved items for an RFQ.">
    <WorkspaceQueue table={queue} config={tables.urgentRequests} placeholder="PR number, purpose, or item">
      <div className="records">{queue.items.map((request) => <Disclosure key={request.pr_id} title={request.pr_number}
        subtitle={`${request.requestor_name} · Needed by ${formatNeededBy(request.needed_by_date)}`} state={request.status}>
        <div className="form-stack">
          <p>{request.purpose}</p>
          {request.urgency_reason && <p className="notice warning">{request.urgency_reason}</p>}
          <Table headings={['Item', 'Requested quantity']}>{request.lines.map((line) => <tr key={line.pr_line_id}>
            <td>{line.material_name ?? line.spec_description ?? '—'}</td><td>{qty(line.requested_qty)} {line.uom}</td>
          </tr>)}</Table>
          {request.requestor_id !== user.user_id && <DecisionForm action={action}
            endpoint={`/purchase-requests/${request.pr_id}/purchasing-decision`} approveLabel="Approve for RFQ" />}
        </div>
      </Disclosure>)}</div>
    </WorkspaceQueue>
    {(action.error || action.success) && <div className="panel-body"><Feedback action={action} /></div>}
  </Panel>;
}

function RfqCreate(props: ViewProps) {
  const { site, api, revision } = props;
  const action = useAction(api);
  const { errors, validate } = useFormValidation();
  const { data, error } = useWorkspaceResource<{ items: Pick<PR, 'pr_id' | 'pr_number' | 'purpose'>[] }>(
    api, `/purchase-requests/rfq-candidates?site_id=${site.site_id}`, revision);
  const eligible = data?.items ?? [];
  return <Panel title="Create RFQ" blurb="Start a quotation round from an approved purchase request.">
    {eligible.length ? <form className="panel-body form-stack" noValidate onSubmit={(event) => {
      const data = formData(event);
      const body = validate(rfqSchema, { pr_id: value(data, 'pr_id'), bid_deadline: value(data, 'bid_deadline') });
      if (body && !Number.isNaN(new Date(body.bid_deadline).getTime())) {
        const form = event.currentTarget;
        void action.submit<{ rfq_number: string }>('/rfqs', body, (result) => `${result.rfq_number} opened.`, () => form.reset());
      }
    }}>
      <div className="field-grid">
        <Field label="Approved purchase request" error={errors.pr_id}><select name="pr_id"><option value="">Select request</option>
          {eligible.map((pr) => <option key={pr.pr_id} value={pr.pr_id}>{pr.pr_number} · {pr.purpose}</option>)}</select></Field>
        <Field label="Bid deadline" error={errors.bid_deadline}><input type="datetime-local" name="bid_deadline" defaultValue={localDate(3) + 'T17:00'} /></Field>
      </div>
      <div className="actions"><button className="btn primary" disabled={action.busy}><Plus size={17} /> Create RFQ</button></div>
      <Feedback action={action} />
    </form> : error ? <div className="panel-body"><div className="notice danger" role="alert">{error}</div></div>
      : <Empty>{data ? 'Approved purchase requests appear here when they are ready for an RFQ.' : 'Loading approved purchase requests…'}</Empty>}
    {!eligible.length && action.success && <div className="panel-body"><Feedback action={action} /></div>}
  </Panel>;
}

function QuoteForm({ rfq, api, workspace }: ViewProps & { rfq: RFQ }) {
  const action = useAction(api);
  const { errors, validate, setErrors } = useFormValidation();
  const [showUnmapped, setShowUnmapped] = useState(false);
  const suppliers = workspace.suppliers.filter((supplier) => !rfq.quotations.some((q) => q.supplier_id === supplier.supplier_id));
  const options = suppliers.filter((supplier) => showUnmapped || suppliesRequest(supplier, rfq));
  const hasEligibleOption = options.some((supplier) => rfq.waiver_approved || suppliesRequest(supplier, rfq));
  const hasUnmapped = suppliers.some((supplier) => !suppliesRequest(supplier, rfq));
  const mismatch = action.error instanceof ApiError && action.error.code === 'SUPPLIER_MATERIAL_MISMATCH';
  if (!suppliers.length) return <><p>All approved suppliers have submitted a quotation.</p><Feedback action={action} /></>;
  return <form className="form-stack subform" noValidate onSubmit={(event) => {
    const data = formData(event);
    const body = validate(quoteSchema, Object.fromEntries(data));
    if (body) {
      const supplier = suppliers.find((entry) => entry.supplier_id === body.supplier_id);
      if (!supplier || (!rfq.waiver_approved && !suppliesRequest(supplier, rfq))) {
        setErrors({ supplier_id: supplierMismatchMessage });
        return;
      }
      const form = event.currentTarget;
      void action.submit(`/rfqs/${rfq.rfq_id}/quotations`, { ...body, warranty_terms: body.warranty_terms || null },
        'Quotation logged.', () => form.reset());
    }
  }}>
    <h3>Log a quotation</h3>
    {hasUnmapped && <label className="check"><input type="checkbox" checked={showUnmapped}
      onChange={(event) => setShowUnmapped(event.target.checked)} /> Show non-catalog suppliers</label>}
    {!hasEligibleOption && <p className="text-sm text-slate-600">{rfq.waiver_approved
      ? 'Show non-catalog suppliers to use the approved waiver.'
      : 'No remaining approved supplier covers all requested materials. Obtain a waiver to use an unmapped supplier.'}</p>}
    <div className="field-grid">
      <Field label="Supplier" error={errors.supplier_id ?? (mismatch ? supplierMismatchMessage : undefined)}
        hint={showUnmapped && hasUnmapped && !rfq.waiver_approved ? supplierMismatchMessage : undefined}>
        <select name="supplier_id" onChange={() => { action.clearFeedback(); setErrors((old) => ({ ...old, supplier_id: '' })); }}>
          <option value="">Select supplier</option>
          {options.map((item) => {
            const mapped = suppliesRequest(item, rfq);
            return <option key={item.supplier_id} value={item.supplier_id} disabled={!mapped && !rfq.waiver_approved}>
              {item.name}{!mapped && ' · Not mapped for requested item'}
            </option>;
          })}
        </select>
      </Field>
      <Field label="Quoted quantity" error={errors.quoted_qty}><input name="quoted_qty" type="number" min=".001" step=".001" /></Field>
      <Field label="Unit price" error={errors.unit_price}><input name="unit_price" type="number" min=".0001" step=".0001" /></Field>
      <Field label="Currency" error={errors.currency}><input name="currency" defaultValue="PHP" maxLength={3} /></Field>
      <Field label="Lead time in days" error={errors.lead_time_days}><input name="lead_time_days" type="number" min="0" step="1" /></Field>
      <Field label="Warranty terms"><input name="warranty_terms" /></Field>
      <Field label="Quotation document URL" error={errors.quote_doc_url}><input name="quote_doc_url" type="url" placeholder="https://" /></Field>
    </div>
    <div className="actions"><button className="btn secondary" disabled={!hasEligibleOption || action.busy}>Save quotation</button></div>
    {!mismatch && <Feedback action={action} />}
  </form>;
}

function AwardForm({ rfq, api, workspace }: ViewProps & { rfq: RFQ }) {
  const action = useAction(api);
  const { errors, validate, setErrors } = useFormValidation();
  const suppliers = new Set(rfq.quotations.map((quote) => quote.supplier_id)).size;
  const documentedWaiver = rfq.waiver_approved && !!rfq.waiver_reason && !!rfq.waiver_doc_url;
  const allowed = suppliers >= 3 || documentedWaiver;
  const approvedSuppliers = new Map(workspace.suppliers.map((supplier) => [supplier.supplier_id, supplier]));
  const eligibleQuotes = new Set(rfq.quotations.flatMap((quote) => {
    const supplier = approvedSuppliers.get(quote.supplier_id);
    return supplier && (rfq.waiver_approved || suppliesRequest(supplier, rfq)) ? [quote.quote_id] : [];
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
    if (allowed) void action.submit<{ po_number: string }>(`/rfqs/${rfq.rfq_id}/award`, body,
      (result) => `Award recorded and ${result.po_number} created.`);
  }}>
    <h3>Award RFQ</h3>
    <div className={`notice ${allowed ? 'good' : 'warning'}`}>
      {documentedWaiver ? 'Documented waiver approved.' : allowed ? 'Three-quote gate met.' : `${suppliers} of 3 supplier quotations logged. Collect the remaining quotations or obtain a documented waiver.`}
    </div>
    <Field label="Winning quotation" error={errors.quote_id ?? (mismatch ? supplierMismatchMessage : undefined)}
      hint={eligibleQuotes.size < rfq.quotations.length ? supplierMismatchMessage : undefined}>
      <select name="quote_id" onChange={() => { action.clearFeedback(); setErrors((old) => ({ ...old, quote_id: '' })); }}>
        <option value="">Select quote</option>
        {rfq.quotations.map((quote) => <option key={quote.quote_id} value={quote.quote_id} disabled={!eligibleQuotes.has(quote.quote_id)}>
          {quote.supplier_name} · {money(quote.unit_price, quote.currency)}{!eligibleQuotes.has(quote.quote_id) && ' · Ineligible supplier'}
        </option>)}
      </select>
    </Field>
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

function RfqRecord({ rfq, ...props }: ViewProps & { rfq: RFQ }) {
  const { canAct } = useWorkflowGuard(props.user);
  const currencies = new Set(rfq.quotations.map((quote) => quote.currency));
  const minPrice = Math.min(...rfq.quotations.map((quote) => Number(quote.unit_price)));
  const minTime = Math.min(...rfq.quotations.map((quote) => quote.lead_time_days));
  const gate = { status: rfq.status, statuses: ['OPEN', 'EVALUATION'] };
  return <Disclosure title={rfq.rfq_number} subtitle={`${rfq.pr_number} · ${rfq.quotations.length} quotes · Bids due ${shortDate(rfq.bid_deadline)}`} state={rfq.status}>
    <div className="form-stack">
      {rfq.quotations.length ? <div className="quote-grid">{rfq.quotations.map((quote) => <div key={quote.quote_id} className="quote-card">
        <h3>{quote.supplier_name}</h3><strong className="quote-value">{money(quote.unit_price, quote.currency)}</strong>
        <p>{qty(quote.quoted_qty)} quoted · {quote.lead_time_days} day{quote.lead_time_days === 1 ? '' : 's'} lead time</p>
        {quote.warranty_terms && <p>{quote.warranty_terms}</p>}
        <div className="tag-list">
          {currencies.size === 1 && Number(quote.unit_price) === minPrice && <span className="tag">Lowest price</span>}
          {quote.lead_time_days === minTime && <span className="tag">Fastest lead</span>}
          {quote.is_selected && <span className="tag">Selected</span>}
        </div>
      </div>)}</div> : <p>No supplier quotations have been logged.</p>}
      {currencies.size > 1 && <p>Quotations use different currencies. Compare converted prices before selecting a supplier.</p>}
      {rfq.waiver_approved && <div className="notice good">Waiver approved · {rfq.waiver_reason}</div>}
      {canAct({ roles: ['PROCUREMENT_SPEC'], ...gate }) && <>
        <QuoteForm rfq={rfq} {...props} /><AwardForm rfq={rfq} {...props} />
      </>}
      {canAct({ roles: ['STRATEGIC_LEAD'], ...gate }) && !rfq.waiver_approved && rfq.quotations.length < 3 && <WaiverForm rfq={rfq} {...props} />}
    </div>
  </Disclosure>;
}

function PoRecord({ order, ...props }: ViewProps & { order: PO }) {
  const { canAct } = useWorkflowGuard(props.user);
  const action = useAction(props.api);
  return <Disclosure title={order.po_number} subtitle={`${order.supplier_name} · ${money(order.total_amount, order.currency)}`} state={order.status}>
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

export default function Purchasing(props: ViewProps) {
  const rfqs = useAsyncWorkspaceTable<RFQ>(props.api, tables.rfqs, props.site.site_id, props.revision);
  const orders = useAsyncWorkspaceTable<PO>(props.api, tables.orders, props.site.site_id, props.revision);
  return <div className="section-stack">
    {props.user.role === 'PROCUREMENT_SPEC' && <><UrgentRequests {...props} /><RfqCreate {...props} /></>}
    <div className="equal-columns">
      <Panel title="Requests for quotation" blurb="Open an RFQ to see supplier pricing and lead times.">
        <WorkspaceQueue table={rfqs} config={tables.rfqs} placeholder="RFQ, item, or supplier">
          <div className="records">{rfqs.items.map((rfq) => <RfqRecord {...props} rfq={rfq} key={rfq.rfq_id} />)}</div>
        </WorkspaceQueue>
      </Panel>
      <Panel title="Purchase orders" blurb="Review line quantities and approval status.">
        <WorkspaceQueue table={orders} config={tables.orders} placeholder="PO, item, or supplier">
          <div className="records">{orders.items.map((order) => <PoRecord {...props} key={order.po_id} order={order} />)}</div>
        </WorkspaceQueue>
      </Panel>
    </div>
  </div>;
}
