import { useRef, useState, type FormEvent, type SetStateAction } from 'react';
import { ArrowDownUp, ArrowRight, CircleHelp, ClipboardList, FileCheck2, PackageCheck, PackageSearch, Plus, Trash2 } from 'lucide-react';
import { ApiError } from '../api/client';
import { ComplianceUpload, useComplianceUploads } from '../components/ComplianceUpload';
import { NeededByField } from '../components/NeededByField';
import { cn, CostCenterPill, Feedback, Field, Panel, qty, useFormValidation, value } from '../components/ui';
import type { ViewProps } from '../components/ui';
import { useAction } from '../hooks/useWorkflowGuard';
import { useWorkspaceResource } from '../hooks/useWorkspace';
import { isCurrentNeededBy, neededByError, todayAtSite } from '../validation/neededBy';
import PurchaseRequestQueue from './PurchaseRequestQueue';
import { costCenterMaterialMessage, createPrSchema, duplicateRequestItemMessage, quantity } from '../validation/workflowSchemas';

export interface IssuePrefill {
  siteId: string;
  lines: { materialId: string; quantity: string }[];
  linkedRequest?: { id: string; costCenterId: string };
}

interface Props extends ViewProps { goToInventory: (prefill: IssuePrefill) => void }

const stockRedirectMessage = 'There is sufficient stock available for this item. Please proceed to Request Stock instead.';

interface RequestLine {
  key: string;
  item_type: 'STANDARD' | 'NON_STANDARD';
  material_id: string;
  spec_description: string;
  requested_qty: string;
  uom: string;
  requires_food_safety: boolean;
  food_safety_doc_url: string | null;
  quantityTouched: boolean;
  duplicateWarning?: { materialId: string; targetRowIndex: number };
}

function newLine(): RequestLine {
  return {
    key: crypto.randomUUID(), item_type: 'STANDARD', material_id: '', spec_description: '', requested_qty: '',
    uom: '', requires_food_safety: false, food_safety_doc_url: null, quantityTouched: false,
  };
}

function RequestForm({ api, catalog, site, select, goToInventory }: Props & { select: (id: string) => void }) {
  const [lines, setLines] = useState(() => [newLine()]);
  const [formSubmitAttempted, setFormSubmitAttempted] = useState(false);
  const [neededBy, setNeededBy] = useState(todayAtSite);
  const [actionSite, setActionSite] = useState(site.site_id);
  const quantityInputs = useRef(new Map<string, HTMLInputElement>());
  const action = useAction(api);
  const { isUploading, setUploading } = useComplianceUploads();
  const { errors, validate, setErrors } = useFormValidation();
  const stockConflict = actionSite === site.site_id
    && action.error instanceof ApiError && action.error.code === 'STOCK_AVAILABLE_REDIRECT';
  function clearError(...fields: string[]) {
    setErrors((old) => {
      if (!fields.some((field) => field in old)) return old;
      const next = { ...old };
      fields.forEach((field) => delete next[field]);
      return next;
    });
  }
  const availableMaterials = catalog.filter((item) => item.is_active && item.is_standard);
  const materialsById = new Map(availableMaterials.map((item) => [item.material_id, item]));
  const siteDefaultCenter = site.cost_centers[0];
  const assignments = lines.map((line) => line.item_type === 'NON_STANDARD' ? siteDefaultCenter
    : site.cost_centers.find((center) => center.cost_center_id === materialsById.get(line.material_id)?.default_cost_center_id));
  const requestCenters = [...new Map(assignments.flatMap((center) => center ? [[center.cost_center_id, center] as const] : [])).values()];
  const invalidMaterials = assignments.some((assignment) => !assignment);
  const invalidNeededBy = !isCurrentNeededBy(neededBy);
  const standardLines = lines.flatMap((line) => {
    if (line.item_type !== 'STANDARD' || !line.material_id) return [];
    const item = materialsById.get(line.material_id);
    return item ? [{ item, quantity: line.requested_qty }] : [];
  });
  const stockedLine = standardLines.find(({ item, quantity }) => Number(quantity) > 0
    && Number(item.available_qty) >= Number(quantity));
  const hasSufficientStock = stockedLine !== undefined;
  const previewItem = stockedLine?.item ?? standardLines[0]?.item;
  const selectedMaterials = new Set(standardLines.map(({ item }) => item.material_id));

  function updateLine(key: string, change: Partial<RequestLine>) {
    setLines((old) => {
      const previousMaterial = old.find((line) => line.key === key)?.material_id;
      return old.map((line) => {
        if (line.key === key) return { ...line, ...change };
        if (line.duplicateWarning?.materialId && line.duplicateWarning.materialId === previousMaterial
          && change.material_id !== undefined && change.material_id !== previousMaterial) {
          return { ...line, duplicateWarning: undefined };
        }
        return line;
      });
    });
  }

  function selectMaterial(line: RequestLine, index: number, chosenId: string, selectEl: HTMLSelectElement) {
    const targetRowIndex = chosenId === '' ? -1 : lines.findIndex((other) =>
      other.key !== line.key && other.item_type === 'STANDARD' && other.material_id === chosenId);
    const isDuplicate = targetRowIndex !== -1;
    const item = isDuplicate ? undefined : materialsById.get(chosenId);
    if (!item) selectEl.value = '';
    if (stockConflict) action.clearFeedback();
    updateLine(line.key, {
      material_id: item?.material_id ?? '',
      uom: item?.uom ?? '',
      requires_food_safety: item?.requires_food_safety === true,
      food_safety_doc_url: null,
      quantityTouched: isDuplicate ? false : line.quantityTouched,
      duplicateWarning: isDuplicate ? { materialId: chosenId, targetRowIndex } : undefined,
    });
    clearError(`lines.${index}.material_id`, `lines.${index}.food_safety_doc_url`, `lines.${index}.uom`);
  }

  function removeLine(key: string) {
    if (stockConflict) action.clearFeedback();
    setLines((old) => {
      const index = old.findIndex((line) => line.key === key);
      return old.filter((line) => line.key !== key).map((line) => {
        const warning = line.duplicateWarning;
        if (!warning || warning.targetRowIndex < index) return line;
        return { ...line, duplicateWarning: warning.targetRowIndex === index
          ? undefined : { ...warning, targetRowIndex: warning.targetRowIndex - 1 } };
      });
    });
  }

  function handleCreateDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invalidMaterials || hasSufficientStock || isUploading || action.busy) return;
    setFormSubmitAttempted(true);
    const form = event.currentTarget;
    const data = new FormData(form);
    const request = validate(createPrSchema, {
      site_id: site.site_id, needed_by_date: neededBy, purpose: value(data, 'purpose'),
      lines: lines.map((line) => {
        const item = materialsById.get(line.material_id);
        return {
          item_type: line.item_type, material_id: line.material_id, spec_description: line.spec_description,
          requested_qty: line.requested_qty, uom: line.item_type === 'STANDARD' ? item?.uom ?? '' : line.uom,
          food_safety_doc_url: (item?.requires_food_safety ?? line.requires_food_safety) ? line.food_safety_doc_url ?? '' : '',
        };
      }),
    });
    if (!request) return;
    const missingDocs = Object.fromEntries(request.lines.flatMap((line, index) =>
      materialsById.get(line.material_id)?.requires_food_safety && !line.food_safety_doc_url
        ? [[`lines.${index}.food_safety_doc_url`, 'Provide the food safety document URL.']] : []));
    if (Object.keys(missingDocs).length) { setErrors(missingDocs); return; }
    setActionSite(site.site_id);
    void action.submit<{ pr_id: string; pr_number: string }>('/purchase-requests', {
      ...request, lines: request.lines.map((line) => ({ ...line, material_id: line.material_id || null,
        spec_description: line.spec_description || null })),
    }, (created) => `${created.pr_number} saved as a draft.`, (created) => {
      if (!form.isConnected || form.dataset.siteId !== request.site_id) return;
      form.reset(); setLines([newLine()]); setFormSubmitAttempted(false); setNeededBy(todayAtSite());
      select(created.pr_id);
    });
  }

  return <div className="dashboard-columns">
    <Panel title="New purchase request" blurb="Enter the request details and add the items you need.">
      <form className="panel-body form-stack" data-site-id={site.site_id} noValidate onSubmit={handleCreateDraft}>
        <NeededByField value={neededBy} error={errors.needed_by_date ?? (invalidNeededBy ? neededByError : undefined)}
          onChange={(next) => { setNeededBy(next); clearError('needed_by_date'); }} />
        <Field label="Business purpose" error={errors.purpose}><textarea name="purpose" rows={2} placeholder="Describe what the materials or services are needed for" onChange={() => clearError('purpose')} /></Field>
        <div className="line-heading"><h3>Request items</h3><button type="button" className="btn secondary small" onClick={() => setLines((old) => [...old, newLine()])}><Plus size={15} /> Add item</button></div>
        {lines.map((line, index) => {
          const item = materialsById.get(line.material_id);
          const error = (name: string) => errors[`lines.${index}.${name}`];
          const duplicate = line.duplicateWarning;
          const hasItem = Boolean(item) || (line.item_type === 'NON_STANDARD' && Boolean(line.spec_description.trim()));
          const showQuantityError = hasItem && (line.quantityTouched || formSubmitAttempted);
          const requestedQty = Number(line.requested_qty);
          const quantityError = showQuantityError
            ? !Number.isFinite(requestedQty) || requestedQty <= 0
              ? 'Quantity must be greater than zero.'
              : quantity.safeParse(line.requested_qty).error?.issues[0]?.message
            : undefined;
          return <div className="line-card" key={line.key}>
            <div className="line-fields">
              <Field label="Item type"><select value={line.item_type} onChange={(event) => {
                if (stockConflict) action.clearFeedback();
                updateLine(line.key, {
                  item_type: event.target.value as RequestLine['item_type'], material_id: '', spec_description: '', uom: '',
                  requires_food_safety: false, food_safety_doc_url: null, quantityTouched: false, duplicateWarning: undefined,
                });
                clearError(`lines.${index}.material_id`, `lines.${index}.spec_description`,
                  `lines.${index}.food_safety_doc_url`, `lines.${index}.uom`);
              }}>
                <option value="STANDARD">Catalog item</option><option value="NON_STANDARD">Non-standard item</option>
              </select></Field>
              {line.item_type === 'STANDARD' ? <div className="field">
                <Field label="Material" error={duplicate ? duplicateRequestItemMessage : error('material_id')}>
                  <select value={item?.material_id ?? ''} onChange={(event) => {
                    const chosenId = event.target.value;
                    const selectEl = event.currentTarget;
                    selectMaterial(line, index, chosenId, selectEl);
                  }}>
                    <option value="">Select material</option>{availableMaterials.map((entry) =>
                      <option key={entry.material_id} value={entry.material_id}>{entry.name}</option>)}
                  </select>
                </Field>
                {duplicate && <button type="button" className="text-btn justify-self-start text-sm" onClick={() => {
                  const target = lines[duplicate.targetRowIndex];
                  if (target?.material_id === duplicate.materialId) quantityInputs.current.get(target.key)?.focus();
                }}>Adjust existing quantity</button>}
              </div> : <Field label="Item specification" error={error('spec_description')}>
                <input value={line.spec_description} placeholder="Describe specifications" onChange={(event) => {
                  updateLine(line.key, { spec_description: event.target.value });
                  clearError(`lines.${index}.spec_description`);
                }} />
              </Field>}
              <Field label="Quantity" error={quantityError}><input type="number" step=".001" min=".001" value={line.requested_qty}
                ref={(input) => {
                  if (input) quantityInputs.current.set(line.key, input);
                  else quantityInputs.current.delete(line.key);
                }}
                onBlur={() => { if (!line.quantityTouched) updateLine(line.key, { quantityTouched: true }); }}
                onChange={(event) => {
                  if (stockConflict) action.clearFeedback();
                  updateLine(line.key, { requested_qty: event.target.value, quantityTouched: true });
                }} placeholder="0" /></Field>
              {lines.length > 1 && <button type="button" className="icon-btn destructive" aria-label={`Remove item ${index + 1}`}
                onClick={() => removeLine(line.key)}><Trash2 size={17} /></button>}
            </div>
            {assignments[index] ? <CostCenterPill center={assignments[index]} />
              : (line.material_id || line.item_type === 'NON_STANDARD') && <p className="text-xs text-rose-700" role="alert">
                {line.item_type === 'STANDARD' ? costCenterMaterialMessage : 'No cost center is configured for this site.'}
              </p>}
            {line.item_type === 'NON_STANDARD' && <Field label="Unit of measure" error={error('uom')}>
              <input value={line.uom} placeholder="e.g. EACH" onChange={(event) => {
                updateLine(line.key, { uom: event.target.value });
                clearError(`lines.${index}.uom`);
              }} />
            </Field>}
            {Boolean(line.material_id) && item?.requires_food_safety === true && <ComplianceUpload key={item.material_id} api={api}
              label="Food safety document" value={line.food_safety_doc_url ?? ''} error={error('food_safety_doc_url')} disabled={action.busy}
              onChange={(url) => {
                setLines((old) => old.map((entry) => entry.key === line.key && entry.material_id === line.material_id
                  ? { ...entry, food_safety_doc_url: url || null } : entry));
                clearError(`lines.${index}.food_safety_doc_url`);
              }} onUploading={setUploading} />}
          </div>;
        })}
        {actionSite === site.site_id && !(stockConflict && hasSufficientStock) && <Feedback action={action} />}
        {requestCenters.length > 0 && <div className="grid gap-2" aria-label="Request cost centers">
          <span className="text-sm font-semibold">Request cost centers</span>
          <div className="flex flex-wrap gap-2">{requestCenters.map((center) => <CostCenterPill key={center.cost_center_id} center={center} />)}</div>
        </div>}
        {stockedLine && <div className="flex items-start gap-3 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-950" role="status">
          <PackageCheck size={20} className="mt-0.5 shrink-0 text-emerald-700" aria-hidden="true" />
          <div>
            <p className="font-semibold">{stockRedirectMessage}</p>
            <p className="mt-1">Available: {qty(stockedLine.item.available_qty)} {stockedLine.item.uom} · {stockedLine.item.name}</p>
          </div>
        </div>}
        <div className="actions form-footer">
          {stockedLine && <button type="button"
            className="btn bg-emerald-600 text-white font-semibold ring-2 ring-emerald-500/40 shadow-md hover:bg-emerald-700 transition-all motion-reduce:transition-none"
            onClick={() => goToInventory({
              siteId: site.site_id,
              lines: [{ materialId: stockedLine.item.material_id, quantity: stockedLine.quantity }],
            })}>Request stock instead <ArrowRight size={16} aria-hidden="true" /></button>}
          <button type="submit" disabled={invalidMaterials || invalidNeededBy || hasSufficientStock || isUploading || action.busy}
            className={cn('btn font-semibold', hasSufficientStock
              ? 'bg-slate-200 text-slate-400 border-slate-300! opacity-60! cursor-not-allowed! pointer-events-none'
              : 'bg-sky-600 hover:bg-sky-700 text-white cursor-pointer')}>
            <Plus size={17} /> {action.busy ? 'Saving…' : 'Create draft PR'}
          </button>
        </div>
      </form>
    </Panel>
    <div className="side-stack">
      <Panel title="Live site stock" action={<span className="stock-live"><span /> Live</span>}>
        <div className="panel-body form-stack">
          {previewItem ? <div className={`notice ${hasSufficientStock ? 'good' : 'info'}`}><PackageSearch size={18} />
            <div><strong>{previewItem.name}</strong><p>{qty(previewItem.available_qty)} {previewItem.uom} available at {site.site_code}.</p></div>
          </div>
            : <div className="notice info"><PackageSearch size={18} /><span>Select a catalog item to see its available stock.</span></div>}
          <ul className="stock-list">{catalog.map((item) => <li key={item.material_id}
            className={cn(selectedMaterials.has(item.material_id) && 'rounded-md bg-sky-50/70 ring-2 ring-sky-500')}>
            <div><strong>{item.name}</strong><small className="mono">{item.item_code}</small></div>
            <span><strong>{qty(item.available_qty)}</strong><small>{item.uom}</small></span>
          </li>)}</ul>
        </div>
      </Panel>
      <div className="help-card"><CircleHelp size={19} /><div><strong>From draft to approval</strong><p>Submit a saved draft to send it to ODM for review.</p></div></div>
    </div>
  </div>;
}

export default function Requisition(props: Props) {
  const siteId = props.site.site_id;
  const [selection, setSelection] = useState<{ siteId: string; prId: string } | null>(null);
  const selectedPrId = selection?.siteId === siteId ? selection.prId : null;
  function select(next: SetStateAction<string | null>) {
    setSelection((old) => {
      const prId = typeof next === 'function' ? next(old?.siteId === siteId ? old.prId : null) : next;
      if (old && old.siteId !== siteId && typeof next === 'function' && prId === null) return old;
      return prId ? { siteId, prId } : null;
    });
  }
  const { data: summary, error: summaryError } = useWorkspaceResource<{ total: number; awaiting: number; approved: number }>(
    props.api, `/purchase-requests/summary?site_id=${props.site.site_id}`, props.revision);
  return <div className="section-stack">
    <div className="stats-grid">
      <div className="stat"><span className="stat-icon"><ClipboardList size={19} /></span><div><span>Purchase requests</span><strong>{qty(summary?.total)}</strong></div></div>
      <div className="stat"><span className="stat-icon stat-amber"><ArrowDownUp size={19} /></span><div><span>Awaiting ODM</span><strong>{qty(summary?.awaiting)}</strong></div></div>
      <div className="stat"><span className="stat-icon stat-green"><FileCheck2 size={19} /></span><div><span>Approved requests</span><strong>{qty(summary?.approved)}</strong></div></div>
    </div>
    {summaryError && <div className="notice danger" role="alert">{summaryError}</div>}
    {props.user.role === 'REQUESTOR' && <RequestForm {...props} select={select} />}
    <PurchaseRequestQueue key={siteId} {...props} selection={selectedPrId} select={select} />
  </div>;
}
