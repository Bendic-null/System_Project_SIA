import { Check, Users } from 'lucide-react';
import { cn, Panel } from '../components/ui';
import type { RFQ, Supplier, SupplierRequirements } from '../types/workflow';

export function suppliesRequest(supplier: Supplier, request: SupplierRequirements) {
  return supplier.is_approved_vendor
    && request.requested_material_ids.every((id) => supplier.supplied_material_ids.includes(id))
    && request.requested_cost_center_codes.every((code) => supplier.accredited_cost_center_codes.includes(code));
}

const categories: Record<string, string> = {
  'CC-CEB-QA': 'Food / QA', 'CC-CEB-PROD': 'Production', 'CC-MND-WH': 'Warehouse',
};

interface LiveSupplierProps {
  suppliers: Supplier[];
  request?: SupplierRequirements;
  rfq?: RFQ;
  selectedId: string;
  onSelect?: (id: string) => void;
}

export default function LiveSuppliers({ suppliers, request, rfq, selectedId, onSelect }: LiveSupplierProps) {
  const eligible: Supplier[] = [];
  const other: Supplier[] = [];
  for (const supplier of suppliers) {
    if (request && suppliesRequest(supplier, request)) eligible.push(supplier);
    else other.push(supplier);
  }
  const quoted = new Set(rfq?.quotations.map((quote) => quote.supplier_id));

  function group(items: Supplier[], matching: boolean) {
    const title = matching ? 'Eligible / Matching Suppliers' : 'Other / Non-Matching Suppliers — Different Category';
    return <section aria-label={title} className={cn(!matching && 'mt-4 border-t border-slate-200 pt-4')}>
      <h3 className={cn('flex items-center justify-between gap-2 pb-2 text-sm font-semibold',
        matching ? 'text-emerald-800' : 'text-slate-600')}>
        {title}
        <span className={cn('rounded-full px-2 py-0.5 text-xs', matching ? 'bg-emerald-100' : 'bg-slate-100')}>{items.length}</span>
      </h3>
      {!items.length && <p className="text-sm text-slate-600">{matching
        ? 'No approved supplier covers all requested items and cost centers.' : 'All suppliers match this request.'}</p>}
      <div className="grid gap-2">{items.map((supplier) => {
        const alreadyQuoted = quoted.has(supplier.supplier_id);
        const selected = supplier.supplier_id === selectedId;
        return <article key={supplier.supplier_id} className={cn('rounded-lg border p-3 text-sm',
          matching ? selected ? 'border-emerald-500 bg-emerald-50' : 'border-emerald-100' : 'border-slate-200 bg-slate-50 opacity-75')}>
          <strong className="block font-semibold">{supplier.name}</strong>
          <span className="mt-1 block text-xs text-slate-600">{supplier.supplier_code} · {supplier.payment_terms ?? 'Terms pending'}</span>
          <div className="mt-2 flex flex-wrap items-center gap-1">
            {supplier.accredited_cost_center_codes.map((code) => <span key={code} title={code}
              className={cn('rounded px-1.5 py-0.5 text-xs', matching ? 'bg-emerald-50 text-emerald-800' : 'bg-slate-200 text-slate-700')}>
              {categories[code] ?? code}
            </span>)}
            {!matching && <span className="text-xs font-semibold text-slate-700">Not accredited for this item</span>}
            {alreadyQuoted ? <span className="ml-auto inline-flex items-center gap-1 text-xs font-semibold"><Check size={14} />Quoted</span>
              : matching && onSelect && <button type="button" aria-pressed={selected} onClick={() => onSelect(supplier.supplier_id)}
                className="ml-auto rounded border border-emerald-200 bg-white px-2 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-50">
                {selected ? 'Selected' : 'Select for Quote'}
              </button>}
          </div>
        </article>;
      })}</div>
    </section>;
  }

  return <aside className="min-w-0 lg:sticky lg:top-4 lg:col-span-4">
    <Panel title="Live Suppliers" action={<Users aria-hidden="true" className="text-emerald-700" size={19} />}>
      <div className="panel-body">
        {!request ? <p className="text-sm text-slate-600">Select an approved PR or RFQ to filter accredited suppliers</p> : <>
          <div className="mb-4 flex flex-wrap gap-1" role="status">
            {request.requested_cost_center_codes.map((code) => <span key={code}
              className="rounded-md bg-sky-50 px-2 py-1 text-xs font-semibold text-sky-800">
              {categories[code] ? `${categories[code]} (${code})` : code}
            </span>)}
          </div>
          <div className="lg:max-h-[calc(100vh-14rem)] lg:overflow-y-auto lg:pr-1" key={rfq?.rfq_id ?? request.requested_material_ids.join()}>
            {group(eligible, true)}
            {group(other, false)}
          </div>
        </>}
      </div>
    </Panel>
  </aside>;
}
