import { useCallback, useState } from 'react';
import { ArrowRight, CheckCircle2, FileCheck2, LockKeyhole, X } from 'lucide-react';
import { z } from 'zod';
import { ComplianceUpload, useComplianceUploads } from '../components/ComplianceUpload';
import { ConfirmButton, Disclosure, Empty, Feedback, Field, Panel, Table, formData, money, qty, shortDate, useFormValidation, value } from '../components/ui';
import type { ViewProps } from '../components/ui';
import WorkspaceTabs from '../components/WorkspaceTabs';
import { WorkspaceQueue } from '../components/WorkspacePaginationBar';
import { navigateReceivingTab, receivingTabOf, useWorkspaceLocation } from '../hooks/workspaceLocation';
import { useAsyncWorkspaceTable } from '../hooks/useAsyncWorkspaceTable';
import { useAction, useWorkflowGuard } from '../hooks/useWorkflowGuard';
import { useWorkspaceResource } from '../hooks/useWorkspace';
import type { GR, Invoice, NumberValue } from '../types/workflow';
import { tables } from '../types/workspaceTables';
import { decimal, documentUrl, optionalUrl, price, quantity, requiredText, uuid } from '../validation/workflowSchemas';

const inspectionSchema = z.object({
  lines: z.array(z.object({ po_line_id: uuid, accepted_qty: decimal, rejected_qty: decimal,
    coa_doc_url: optionalUrl })),
  rejection_reason: z.string().trim(), evidence_url: optionalUrl,
});
const invoiceSchema = z.object({ supplier_invoice_no: requiredText, billed_qty: quantity, billed_amount: price(2) });
const paymentSchema = z.object({ payment_reference: requiredText });

interface ReceiptResult {
  gr_number: string;
  status: string;
  lines: { po_line_id: string; item_description: string; batch_lot_no: string; bin_location: string; expiry_display: string }[];
}

function Inspection({ receipt, api, onPosted }: ViewProps & { receipt: GR; onPosted: (result: ReceiptResult) => void }) {
  const action = useAction(api);
  const [amounts, setAmounts] = useState<Record<string, { accepted: string; rejected: string }>>({});
  const { errors, validate, setErrors } = useFormValidation();
  const [confirmation, setConfirmation] = useState<z.infer<typeof inspectionSchema> | null>(null);
  const { isUploading, setUploading } = useComplianceUploads();
  const onUploading = useCallback((id: string, uploading: boolean) => {
    if (uploading) setConfirmation(null);
    setUploading(id, uploading);
  }, [setUploading]);
  const rejected = Object.values(amounts).some((line) => Number(line.rejected) > 0);
  return <form className="form-stack" noValidate onSubmit={(event) => {
    const data = formData(event);
    if (isUploading || action.busy) return;
    const body = validate(inspectionSchema, {
      rejection_reason: value(data, 'reason'), evidence_url: value(data, 'evidence'),
      lines: receipt.po_lines.map((line) => ({
        po_line_id: line.po_line_id, accepted_qty: amounts[line.po_line_id]?.accepted || '0',
        rejected_qty: amounts[line.po_line_id]?.rejected || '0',
        coa_doc_url: value(data, `coa-${line.po_line_id}`),
      })),
    });
    if (!body) { setConfirmation(null); return; }
    const nextErrors: Record<string, string> = {};
    const activeLines = body.lines.filter((line) => Number(line.accepted_qty) || Number(line.rejected_qty));
    if (!activeLines.length) nextErrors.lines = 'Enter an accepted or rejected amount on a purchase order line.';
    if (rejected && !body.rejection_reason) nextErrors.rejection_reason = 'Enter the reason for the rejection.';
    if (rejected && !body.evidence_url) nextErrors.evidence_url = 'Provide a photo evidence URL.';
    body.lines.forEach((line, index) => {
      const poLine = receipt.po_lines[index];
      const accepted = Number(line.accepted_qty);
      if (accepted <= 0) return;
      const limit = Number(poLine.ordered_qty) * (1 + Number(poLine.tolerance_pct) / 100);
      if (accepted + Number(poLine.received_qty) - limit > 1e-9) nextErrors[`lines.${index}.accepted_qty`] = 'This quantity exceeds the remaining PO tolerance.';
      if (poLine.requires_coa && !line.coa_doc_url) nextErrors[`lines.${index}.coa_doc_url`] = 'A certificate of analysis is required.';
    });
    setErrors(nextErrors);
    setConfirmation(Object.keys(nextErrors).length ? null : { ...body, lines: activeLines });
  }} onChange={() => setConfirmation(null)}>
    {receipt.po_lines.map((line, index) => {
      const id = line.po_line_id;
      const getError = (field: string) => errors[`lines.${index}.${field}`];
      const count = amounts[id] ?? { accepted: '', rejected: '' };
      const setCount = (key: 'accepted' | 'rejected', value: string) => setAmounts((old) => ({ ...old, [id]: { ...count, [key]: value } }));
      const accepting = Number(count.accepted) > 0;
      return <div className="line-card" key={id}>
        <h3>{line.item_description}</h3>
        <p>{qty(line.ordered_qty)} {line.uom} ordered · {qty(line.received_qty)} received · {qty(line.tolerance_pct)}% tolerance</p>
        {line.material_id && <div className="flex flex-wrap gap-2 text-xs font-medium text-slate-700">
          <span className="rounded-md bg-slate-100 px-2 py-1">Lot #: Auto-generated on post (LOT-YYYYMMDD-XXXX)</span>
          <span className="rounded-md bg-slate-100 px-2 py-1">Bin: Auto-assigned by category/site</span>
          <span className="rounded-md bg-sky-50 px-2 py-1 text-sky-800">
            {line.effective_shelf_life_days == null ? 'Expiry: N/A (Non-Consumable / MRO)'
              : `Expiry: Auto-calculated (+${line.effective_shelf_life_days}d)`}
          </span>
        </div>}
        <div className="field-grid">
          <Field label="Accepted quantity" error={getError('accepted_qty')}><input type="number" min="0" step=".001" value={count.accepted} onChange={(e) => setCount('accepted', e.target.value)} placeholder="0" /></Field>
          <Field label="Rejected quantity" error={getError('rejected_qty')}><input type="number" min="0" step=".001" value={count.rejected} onChange={(e) => setCount('rejected', e.target.value)} placeholder="0" /></Field>
        </div>
        {accepting && line.requires_coa && <ComplianceUpload api={api} label="COA document" name={`coa-${id}`}
          error={getError('coa_doc_url')} disabled={action.busy} onUploading={onUploading} onChange={() => {
            setConfirmation(null);
            const errorKey = `lines.${index}.coa_doc_url`;
            setErrors((old) => {
              if (!old[errorKey]) return old;
              const next = { ...old };
              delete next[errorKey];
              return next;
            });
          }} />}
      </div>;
    })}
    {rejected && <div className="field-grid">
      <Field label="Rejection reason" error={errors.rejection_reason}><textarea name="reason" rows={2} /></Field>
      <Field label="Photo evidence URL" error={errors.evidence_url}><input name="evidence" type="url" placeholder="https://" /></Field>
    </div>}
    {errors.lines && <p className="inline-error" role="alert">{errors.lines}</p>}
    <div className="actions">
      {confirmation ? <ConfirmButton label="Post goods receipt" detail="Post this inspection and update inventory for the accepted quantities."
        disabled={action.busy || isUploading} confirm={() => {
          const body = { ...confirmation, rejection_reason: confirmation.rejection_reason || null };
          void action.submit<ReceiptResult>(`/goods-receipts/${receipt.gr_id}/post`, body, '', onPosted);
        }} /> : <button className="btn primary" disabled={action.busy || isUploading}>Review and post receipt <ArrowRight size={16} /></button>}
    </div>
    <Feedback action={action} />
  </form>;
}

function Comparison({ po, gr, bill }: {
  po: { quantity: NumberValue; amount: NumberValue; currency: string };
  gr: { quantity: NumberValue; amount: NumberValue; currency: string };
  bill: { quantity: NumberValue | null; amount: NumberValue | null; currency: string };
}) {
  return <div className="grid gap-2"><h3>3-Way Match</h3><div className="match-grid">{[
    { title: 'Purchase order', label: 'Ordered', ...po },
    { title: 'Digital GR', label: 'Accepted', ...gr },
    { title: 'Supplier invoice', label: 'Billed', ...bill },
  ].map((column) => <div className="match-column" key={column.title}>
    <h3>{column.title}</h3><p>{column.label} quantity <strong>{qty(column.quantity)}</strong></p>
    <p>Value <strong>{column.amount == null || !/^[A-Z]{3}$/.test(column.currency) ? '—' : money(column.amount, column.currency)}</strong></p>
  </div>)}</div></div>;
}

type InvoiceReceipt = Pick<GR, 'gr_id' | 'gr_number' | 'po_id' | 'supplier_id' | 'supplier_name' | 'currency'>
  & Pick<Invoice, 'po_total_amount' | 'ordered_qty' | 'expected_amount'>
  & { suggested_invoice_no: string; accepted_qty_total: NumberValue };

function InvoiceForm({ api, site, revision }: ViewProps) {
  const [selected, setSelected] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [edits, setEdits] = useState<{ number?: string; qty?: string; amount?: string }>({});
  const action = useAction(api);
  const { errors, validate, setErrors } = useFormValidation();
  const { data, error } = useWorkspaceResource<{ items: InvoiceReceipt[] }>(
    api, `/goods-receipts/invoice-candidates?site_id=${site.site_id}`, revision);
  // Hide the submitted suggestion immediately while eligible receipts refresh.
  const receipts = data?.items.filter((item) => item.suggested_invoice_no !== submitted) ?? [];
  const receipt = receipts.find((item) => item.gr_id === selected) ?? receipts[0];
  const number = edits.number ?? receipt?.suggested_invoice_no ?? '';
  const quantity = edits.qty ?? (receipt ? String(receipt.accepted_qty_total) : '');
  const amount = edits.amount ?? (receipt ? Number(receipt.expected_amount).toFixed(2) : '');

  return <Panel title="Log Supplier Invoice" blurb="Check the suggested values against the supplier’s invoice. Edit any differences before matching.">
    {receipt ? <form className="panel-body form-stack" noValidate onSubmit={(event) => {
      event.preventDefault();
      const body = validate(invoiceSchema, { supplier_invoice_no: number, billed_qty: quantity, billed_amount: amount });
      if (!body) return;
      void action.submit<{ match_status: string }>('/invoices/log-and-match',
        { ...body, currency: 'PHP', gr_id: receipt.gr_id, po_id: receipt.po_id, supplier_id: receipt.supplier_id },
        (result) => result.match_status === 'MATCHED' ? 'Invoice matched and ready for Finance.' : 'Invoice logged with a matching variance.',
        () => {
          setSubmitted(receipt.suggested_invoice_no);
          setSelected('');
          setEdits({});
        });
    }}>
      <fieldset disabled={action.busy} className="grid min-w-0 gap-4 md:grid-cols-6">
        <Field label="Posted goods receipt" className="md:col-span-3"><select value={receipt.gr_id} onChange={(e) => {
          setSelected(e.target.value);
          setEdits({});
          setErrors({});
          action.clearFeedback();
        }}>{receipts.map((item) =>
          <option key={item.gr_id} value={item.gr_id}>{item.gr_number} - {item.supplier_name}</option>)}</select></Field>
        <Field label="Supplier invoice number" error={errors.supplier_invoice_no} className="md:col-span-3"
          hint={number === receipt.suggested_invoice_no ? <span className="tag">Auto-generated</span> : 'Vendor reference'}>
          <input name="supplier_invoice_no" value={number} onChange={(e) => setEdits({ ...edits, number: e.target.value })} />
        </Field>
        <Field label="Billed quantity" className="md:col-span-2" error={errors.billed_qty}><input name="billed_qty" type="number" min=".001" step=".001"
          value={quantity} onChange={(e) => setEdits({ ...edits, qty: e.target.value })} /></Field>
        <Field label="Billed amount" className="md:col-span-2" error={errors.billed_amount}><input name="billed_amount" type="number" min=".01" step=".01"
          value={amount} onChange={(e) => setEdits({ ...edits, amount: e.target.value })} /></Field>
        <div className="relative md:col-span-2">
          <Field label="Invoice currency"><input name="currency" value="PHP" readOnly
            className="cursor-not-allowed bg-slate-100! text-slate-700!" /></Field>
          <LockKeyhole aria-hidden="true" size={15} className="pointer-events-none absolute right-3 top-9 text-slate-500" />
        </div>
      </fieldset>
      <Comparison po={{ currency: receipt.currency, quantity: receipt.ordered_qty, amount: receipt.po_total_amount }}
        gr={{ quantity: receipt.accepted_qty_total, amount: receipt.expected_amount, currency: receipt.currency }}
        bill={{ quantity: quantity || null, amount: amount || null, currency: 'PHP' }} />
      <div className="actions"><button className="btn primary" disabled={action.busy}><FileCheck2 size={17} /> Log and match invoice</button></div>
    </form> : !error && <Empty>{data ? 'No posted goods receipts are awaiting an invoice.' : 'Loading posted goods receipts…'}</Empty>}
    {error && <div className="notice danger" role="alert">{error}</div>}
    {(action.success || action.error) && <div className="panel-body"><Feedback action={action} /></div>}
  </Panel>;
}


function Payment({ invoice, api }: ViewProps & { invoice: Invoice }) {
  const action = useAction(api);
  const { errors, validate } = useFormValidation();
  const [payment, setPayment] = useState<z.infer<typeof paymentSchema> | null>(null);
  return <form className="form-stack subform" noValidate onChange={() => setPayment(null)} onSubmit={(event) => {
    setPayment(validate(paymentSchema, Object.fromEntries(formData(event))));
  }}>
    <h3>Record payment</h3>
    <Field label="Payment reference" error={errors.payment_reference}><input name="payment_reference" /></Field>
    <div className="actions">{payment
      ? <ConfirmButton label="Record payment" detail={`Mark invoice ${invoice.supplier_invoice_no} as paid.`}
          disabled={action.busy} confirm={() => void action.submit(`/invoices/${invoice.invoice_id}/pay`, payment, 'Payment recorded.')} />
      : <button className="btn primary" disabled={action.busy}>Review payment</button>}</div>
    <Feedback action={action} />
  </form>;
}

const postedReceipts = { ...tables.receipts, statuses: ['GR_POSTED'] };

function GoodsReceipts(props: ViewProps) {
  const { site, api, revision, user } = props;
  const { canAct } = useWorkflowGuard(user);
  const config = ['DCT', 'FINANCE'].includes(user.role) ? postedReceipts : tables.receipts;
  const receipts = useAsyncWorkspaceTable<GR>(api, config, site.site_id, revision);
  const [posted, setPosted] = useState<ReceiptResult | null>(null);
  return <div className="section-stack">
    {posted && <div className="notice good" role="status">
      <CheckCircle2 size={18} aria-hidden="true" />
      <div className="min-w-0 space-y-2 wrap-anywhere">
        <strong>{posted.gr_number} {posted.status === 'GR_POSTED' ? 'posted' : '· Delivery rejection recorded'}</strong>
        {posted.lines.map((line) => <div key={line.po_line_id}>
          <div className="font-semibold">{line.item_description}</div>
          <div>Lot # {line.batch_lot_no} · Bin {line.bin_location} · Expiry {line.expiry_display}</div>
        </div>)}
      </div>
      <button className="ml-auto" type="button" aria-label="Dismiss receipt summary" onClick={() => setPosted(null)}><X size={16} /></button>
    </div>}
    <Panel title="Goods Receipts" blurb="Inspect deliveries and review posted lots, storage bins, and compliance documents.">
      <WorkspaceQueue table={receipts} config={config} placeholder="GR, PO, item, or supplier">
        <div className="records">{receipts.items.map((receipt) => <Disclosure key={receipt.gr_id} title={receipt.gr_number}
        subtitle={<>{receipt.po_number} · {receipt.supplier_name}{' '}
          {receipt.sap_sync_status === 'DEFERRED_PHASE_2' && <span className="tag">SAP Sync: Phase 2 Hold</span>}
        </>} state={receipt.status}
        open={user.role === 'GR_CREATOR' && receipt.status === 'PENDING_INSPECTION'}>
        {canAct({ roles: ['GR_CREATOR'], status: receipt.status, statuses: ['PENDING_INSPECTION'] })
          ? <Inspection {...props} receipt={receipt} onPosted={setPosted} />
          : receipt.gr_lines.length ? <Table headings={['Item', 'Accepted', 'Rejected', 'Lot', 'Bin', 'Expiry', 'COA']}>
            {receipt.gr_lines.map((line) => <tr key={line.gr_line_id}>
              <td>{line.item_description}</td><td>{qty(line.accepted_qty)}</td><td>{qty(line.rejected_qty)}</td>
              <td>{line.batch_lot_no ?? '—'}</td><td>{line.bin_location ?? '—'}</td>
              <td>{line.expiry_date ? shortDate(line.expiry_date) : 'N/A'}</td>
              <td>{line.coa_doc_url && documentUrl.safeParse(line.coa_doc_url).success
                ? <a href={line.coa_doc_url} target="_blank" rel="noreferrer">View COA</a> : '—'}</td>
            </tr>)}</Table>
          : <p>Expected delivery {shortDate(receipt.expected_delivery_date)}.</p>}
        </Disclosure>)}</div>
      </WorkspaceQueue>
    </Panel>
  </div>;
}

function SupplierInvoices(props: ViewProps) {
  const { site, api, revision, user } = props;
  const { canAct } = useWorkflowGuard(user);
  const invoices = useAsyncWorkspaceTable<Invoice>(api, tables.invoices, site.site_id, revision);
  return <div className="section-stack">
    {user.role === 'DCT' && <InvoiceForm {...props} />}
    <Panel title="Supplier Invoices" blurb="Review the PO, receipt, and billed values before payment.">
      <WorkspaceQueue table={invoices} config={tables.invoices} placeholder="Invoice, PO, GR, or supplier">
        <div className="records">{invoices.items.map((invoice) => <Disclosure key={invoice.invoice_id}
        title={invoice.supplier_invoice_no} subtitle={`${invoice.supplier_name} · ${invoice.po_number} · ${invoice.gr_number}`} state={invoice.match_status}>
        <div className="form-stack">
          <Comparison po={{ amount: invoice.po_total_amount, quantity: invoice.ordered_qty, currency: invoice.po_currency }}
            gr={{ amount: invoice.expected_amount, quantity: invoice.accepted_qty, currency: invoice.po_currency }}
            bill={{ amount: invoice.billed_amount, quantity: invoice.billed_qty, currency: invoice.currency }} />
          {invoice.variance_reason && <div className="notice warning">{invoice.variance_reason}</div>}
          {invoice.payment_reference && <p>Paid {shortDate(invoice.payment_date)} · Reference {invoice.payment_reference}</p>}
          {canAct({ roles: ['FINANCE'], status: invoice.match_status, statuses: ['MATCHED'] }) && <Payment {...props} invoice={invoice} />}
        </div>
        </Disclosure>)}</div>
      </WorkspaceQueue>
    </Panel>
  </div>;
}

const receivingTabs = [
  { id: 'grs', label: 'Goods Receipts', view: GoodsReceipts },
  { id: 'invoices', label: 'Supplier Invoices', view: SupplierInvoices },
] as const;

export default function Receiving(props: ViewProps) {
  const active = receivingTabOf(new URLSearchParams(useWorkspaceLocation()));
  return <WorkspaceTabs department="receiving" label="Receiving views" tabs={receivingTabs}
    active={active} onSelect={navigateReceivingTab} viewProps={props} />;
}
