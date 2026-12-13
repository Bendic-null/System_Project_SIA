import { useCallback, useState } from 'react';
import { ArrowRight, FileCheck2 } from 'lucide-react';
import { z } from 'zod';
import { ComplianceUpload, useComplianceUploads } from '../components/ComplianceUpload';
import { ConfirmButton, Disclosure, Empty, Feedback, Field, Panel, Table, formData, money, qty, shortDate, useFormValidation, value } from '../components/ui';
import type { ViewProps } from '../components/ui';
import { WorkspaceQueue } from '../components/WorkspacePaginationBar';
import { useAsyncWorkspaceTable } from '../hooks/useAsyncWorkspaceTable';
import { useAction, useWorkflowGuard } from '../hooks/useWorkflowGuard';
import { useWorkspaceResource } from '../hooks/useWorkspace';
import type { GR, Invoice, NumberValue } from '../types/workflow';
import { tables } from '../types/workspaceTables';
import { dateValue, decimal, documentUrl, localDate, optionalUrl, price, quantity, requiredText, uuid } from '../validation/workflowSchemas';

const optionalDate = z.union([z.literal('').transform(() => undefined), dateValue]);
const inspectionSchema = z.object({
  lines: z.array(z.object({ po_line_id: uuid, accepted_qty: decimal, rejected_qty: decimal,
    lot_number: z.string().trim(), bin_location: z.string().trim(), expiry_date: optionalDate, coa_doc_url: optionalUrl })),
  rejection_reason: z.string().trim(), evidence_url: optionalUrl,
});
const invoiceSchema = z.object({ supplier_invoice_no: requiredText, billed_qty: quantity, billed_amount: price(2),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Enter a three-letter currency code.') });
const paymentSchema = z.object({ payment_reference: requiredText });

function Inspection({ receipt, api }: ViewProps & { receipt: GR }) {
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
        rejected_qty: amounts[line.po_line_id]?.rejected || '0', lot_number: value(data, `lot-${line.po_line_id}`),
        bin_location: value(data, `bin-${line.po_line_id}`), expiry_date: value(data, `expiry-${line.po_line_id}`),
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
      const minimum = localDate(poLine.min_shelf_life_days ?? 0);
      if (poLine.is_perishable && (!line.expiry_date || line.expiry_date < minimum)) {
        nextErrors[`lines.${index}.expiry_date`] = `Choose an expiry on or after ${shortDate(minimum)}.`;
      }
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
        <div className="field-grid">
          <Field label="Accepted quantity" error={getError('accepted_qty')}><input type="number" min="0" step=".001" value={count.accepted} onChange={(e) => setCount('accepted', e.target.value)} placeholder="0" /></Field>
          <Field label="Rejected quantity" error={getError('rejected_qty')}><input type="number" min="0" step=".001" value={count.rejected} onChange={(e) => setCount('rejected', e.target.value)} placeholder="0" /></Field>
          {accepting && line.material_id && <>
            <Field label="Lot number" hint="Optional. A digital lot number is generated if left empty."><input name={`lot-${id}`} /></Field>
            <Field label="Bin location"><input name={`bin-${id}`} /></Field>
            <Field label="Expiry date" error={getError('expiry_date')} hint={line.is_perishable ? `Minimum shelf life is ${line.min_shelf_life_days ?? 0} days.` : undefined}>
              <input name={`expiry-${id}`} type="date" min={line.is_perishable ? localDate(line.min_shelf_life_days ?? 0) : undefined} /></Field>
            {line.requires_coa && <ComplianceUpload api={api} label="COA document" name={`coa-${id}`}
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
          </>}
        </div>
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
          const body = { ...confirmation, rejection_reason: confirmation.rejection_reason || null,
            lines: confirmation.lines.map((line) => ({ ...line, lot_number: line.lot_number || null, bin_location: line.bin_location || null })) };
          void action.submit<{ gr_number: string; status: string }>(`/goods-receipts/${receipt.gr_id}/post`, body,
            (result) => result.status === 'GR_POSTED' ? `${result.gr_number} posted.` : 'Delivery rejection recorded.');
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
  return <div className="match-grid">{[
    { title: 'Purchase order', label: 'Ordered', ...po },
    { title: 'Goods receipt', label: 'Accepted', ...gr },
    { title: 'Supplier invoice', label: 'Billed', ...bill },
  ].map((column) => <div className="match-column" key={column.title}>
    <h3>{column.title}</h3><p>{column.label} quantity <strong>{qty(column.quantity)}</strong></p>
    <p>Value <strong>{column.amount == null || !/^[A-Z]{3}$/.test(column.currency) ? '—' : money(column.amount, column.currency)}</strong></p>
  </div>)}</div>;
}

type InvoiceReceipt = Pick<GR, 'gr_id' | 'gr_number' | 'po_id' | 'supplier_id' | 'supplier_name' | 'currency'>
  & Pick<Invoice, 'po_total_amount' | 'ordered_qty' | 'accepted_qty' | 'expected_amount'>;

function InvoiceForm({ api, site, revision }: ViewProps) {
  const [selected, setSelected] = useState('');
  const [bill, setBill] = useState({ qty: '', amount: '', currency: '' });
  const action = useAction(api);
  const { errors, validate, setErrors } = useFormValidation();
  const { data, error } = useWorkspaceResource<{ items: InvoiceReceipt[] }>(
    api, `/goods-receipts/invoice-candidates?site_id=${site.site_id}`, revision);
  const receipts = data?.items ?? [];
  const receipt = receipts.find((item) => item.gr_id === selected);
  return <Panel title="Log supplier invoice" blurb="Choose a posted receipt and compare the billed quantity and amount.">
    {receipts.length ? <form className="panel-body form-stack" noValidate onSubmit={(event) => {
      const data = formData(event);
      const body = validate(invoiceSchema, { ...Object.fromEntries(data), billed_qty: bill.qty, billed_amount: bill.amount, currency: bill.currency });
      if (!receipt) { setErrors((old) => ({ ...old, receipt: 'Select a posted goods receipt.' })); return; }
      if (body) {
        const form = event.currentTarget;
        void action.submit<{ match_status: string }>('/invoices/log-and-match',
          { ...body, gr_id: receipt.gr_id, po_id: receipt.po_id, supplier_id: receipt.supplier_id },
          (result) => result.match_status === 'MATCHED' ? 'Invoice matched and ready for Finance.' : 'Invoice logged with a matching variance.',
          () => { form.reset(); setBill({ qty: '', amount: '', currency: receipt.currency }); });
      }
    }}>
      <div className="field-grid">
        <Field label="Posted goods receipt" error={errors.receipt}><select value={selected} onChange={(e) => {
          setSelected(e.target.value);
          setBill({ qty: '', amount: '', currency: receipts.find((item) => item.gr_id === e.target.value)?.currency ?? '' });
        }}><option value="">Select goods receipt</option>{receipts.map((item) =>
          <option key={item.gr_id} value={item.gr_id}>{item.gr_number} · {item.supplier_name}</option>)}</select></Field>
        <Field label="Supplier invoice number" error={errors.supplier_invoice_no}><input name="supplier_invoice_no" placeholder="Supplier reference" /></Field>
        <Field label="Billed quantity" error={errors.billed_qty}><input type="number" min=".001" step=".001" value={bill.qty} onChange={(e) => setBill({ ...bill, qty: e.target.value })} /></Field>
        <Field label="Billed amount" error={errors.billed_amount}><input type="number" min=".01" step=".01" value={bill.amount} onChange={(e) => setBill({ ...bill, amount: e.target.value })} /></Field>
        <Field label="Invoice currency" error={errors.currency}><input value={bill.currency} maxLength={3} onChange={(e) => setBill({ ...bill, currency: e.target.value.toUpperCase() })} /></Field>
      </div>
      {receipt && <Comparison po={{ currency: receipt.currency,
        quantity: receipt.ordered_qty, amount: receipt.po_total_amount }}
        gr={{ quantity: receipt.accepted_qty, amount: receipt.expected_amount, currency: receipt.currency }}
        bill={{ quantity: bill.qty || null, amount: bill.amount || null, currency: bill.currency }} />}
      <div className="actions"><button className="btn primary" disabled={action.busy}><FileCheck2 size={17} /> Log and match invoice</button></div>
      <Feedback action={action} />
    </form> : error ? <div className="panel-body"><div className="notice danger" role="alert">{error}</div></div>
      : <Empty>{data ? 'Post a goods receipt before logging a supplier invoice.' : 'Loading posted goods receipts…'}</Empty>}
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

export default function Receiving(props: ViewProps) {
  const { site, api, revision, user } = props;
  const { canAct } = useWorkflowGuard(user);
  const receipts = useAsyncWorkspaceTable<GR>(api, tables.receipts, site.site_id, revision);
  const invoices = useAsyncWorkspaceTable<Invoice>(api, tables.invoices, site.site_id, revision);
  return <div className="section-stack">
    <Panel title="Goods receipts" blurb="Open a delivery to inspect quantities, lots, and compliance documents.">
      <WorkspaceQueue table={receipts} config={tables.receipts} placeholder="GR, PO, item, or supplier">
        <div className="records">{receipts.items.map((receipt) => <Disclosure key={receipt.gr_id} title={receipt.gr_number}
        subtitle={`${receipt.po_number} · ${receipt.supplier_name}`} state={receipt.status}
        open={user.role === 'GR_CREATOR' && receipt.status === 'PENDING_INSPECTION'}>
        {canAct({ roles: ['GR_CREATOR'], status: receipt.status, statuses: ['PENDING_INSPECTION'] })
          ? <Inspection {...props} receipt={receipt} />
          : receipt.gr_lines.length ? <Table headings={['Item', 'Accepted', 'Rejected', 'Lot', 'Expiry', 'COA']}>
            {receipt.gr_lines.map((line) => <tr key={line.gr_line_id}>
              <td>{line.item_description}</td><td>{qty(line.accepted_qty)}</td><td>{qty(line.rejected_qty)}</td>
              <td>{line.batch_lot_no ?? '—'}</td><td>{shortDate(line.expiry_date)}</td>
              <td>{line.coa_doc_url && documentUrl.safeParse(line.coa_doc_url).success
                ? <a href={line.coa_doc_url} target="_blank" rel="noreferrer">View COA</a> : '—'}</td>
            </tr>)}</Table>
          : <p>Expected delivery {shortDate(receipt.expected_delivery_date)}.</p>}
        </Disclosure>)}</div>
      </WorkspaceQueue>
    </Panel>
    {user.role === 'DCT' && <InvoiceForm {...props} />}
    <Panel title="Supplier invoices" blurb="Review the PO, receipt, and billed values before payment.">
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
