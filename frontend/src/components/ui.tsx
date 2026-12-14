import { cloneElement, isValidElement, useId, useRef, useState } from 'react';
import type { AriaAttributes, FormEvent, ReactNode } from 'react';
import { AlertCircle, CheckCircle2, ChevronRight } from 'lucide-react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { ZodType } from 'zod';
import type { ApiClient } from '../api/client';
import type { Workspace } from '../hooks/useWorkspace';
import type { useAction } from '../hooks/useWorkflowGuard';
import type { CatalogItem, CostCenter, NumberValue, Site, User } from '../types/workflow';
import { decisionSchema } from '../validation/workflowSchemas';

export const cn = (...values: Parameters<typeof clsx>) => twMerge(clsx(...values));

export function BrandSymbol() {
  return <span className="brand-symbol" aria-hidden="true">
    <svg width="22" height="22" viewBox="0 0 64 64" shapeRendering="geometricPrecision">
      <path fill="#ecfdf5" d="M2 50.03 28 5H36L14 43.1H42L46 50.03Z" />
      <path fill="#6ee7b7" d="M2 50.03H46L32 25.78 36 18.86 58 56.96H6Z" />
      <path fill="#10b981" stroke="rgba(6, 55, 43, 0.35)" d="M36 5 62 50.03 58 56.96 36 18.86 22 43.1H14Z" />
    </svg>
  </span>;
}

export const display = (status: string) => status.toLowerCase().replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
export const qty = (value: NumberValue | null | undefined) => value == null ? '—' : new Intl.NumberFormat('en-PH', { maximumFractionDigits: 3 }).format(Number(value));
export const money = (value: NumberValue, currency: string) => new Intl.NumberFormat('en-PH', { style: 'currency', currency, maximumFractionDigits: 4, minimumFractionDigits: 2 }).format(Number(value));
export const shortDate = (value: string | null | undefined) => !value ? '—' : new Intl.DateTimeFormat('en-PH', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(value.slice(0, 10) + 'T00:00:00'));
export type Action = ReturnType<typeof useAction>;
export type FormErrors = Record<string, string>;
export interface ViewProps {
  workspace: Workspace; user: User; site: Site; catalog: CatalogItem[]; api: ApiClient; revision: number;
}

export function useFormValidation() {
  const [errors, setErrors] = useState<FormErrors>({});
  function validate<T>(schema: ZodType<T>, input: unknown) {
    const result = schema.safeParse(input);
    setErrors(result.success ? {} : Object.fromEntries(result.error.issues.map((issue) => [issue.path.join('.'), issue.message])));
    return result.success ? result.data : null;
  }
  return { errors, validate, setErrors };
}

export const value = (form: FormData, key: string) => String(form.get(key) ?? '');

export function CostCenterPill({ center }: { center: Pick<CostCenter, 'code' | 'department_name'> }) {
  return <span className="tag w-fit">Auto-assigned: {center.code} · {center.department_name}</span>;
}
export const formData = (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  return new FormData(event.currentTarget);
};

export function Panel({ title, blurb, action, children, className }: {
  title: string; blurb?: string; action?: ReactNode; children: ReactNode; className?: string;
}) {
  const headingId = useId();
  return <section className={cn('panel', className)} aria-labelledby={headingId}>
    <div className="panel-head">
      <div><h2 id={headingId}>{title}</h2>{blurb && <p>{blurb}</p>}</div>{action}
    </div>
    {children}
  </section>;
}

export function Field({ label, error, children, hint, className }: {
  label: string; error?: string; children: ReactNode; hint?: ReactNode; className?: string;
}) {
  const id = useId();
  const hintId = id + '-hint';
  return <div className={cn('field', error && 'field-error', className)}>
    <label htmlFor={id}>{label}</label>{isValidElement<AriaAttributes & { id?: string }>(children) ? cloneElement(children, {
      id,
      'aria-describedby': error || hint ? hintId : undefined, 'aria-invalid': error ? true : undefined,
    }) : children}
    {error ? <small id={hintId} role="alert">{error}</small> : hint && <small id={hintId}>{hint}</small>}
  </div>;
}

export function Status({ value: status }: { value: string }) {
  const positive = ['APPROVED', 'AWARDED', 'DISPATCHED', 'GR_POSTED', 'FULLY_RECEIVED', 'MATCHED', 'PAID', 'ACKNOWLEDGED', 'PR_CREATED'];
  const negative = ['REJECTED', 'REJECTED_DELIVERY', 'VARIANCE_DISPUTED', 'VARIANCE_BLOCKED', 'DISPUTED'];
  const neutral = ['DRAFT', 'CLOSED', 'CANCELLED'];
  const shade = positive.includes(status) ? 'green' : negative.includes(status) ? 'red' : neutral.includes(status) ? 'gray' : 'amber';
  return <span className={`status status-${shade}`}><span aria-hidden="true" />{display(status)}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function Feedback({ action }: { action: Action }) {
  return <>{action.error && <div className="notice danger" role="alert"><AlertCircle size={17} />{action.error.message}</div>}
    {action.success && <div className="notice good" role="status"><CheckCircle2 size={17} />{action.success}</div>}</>;
}

export function Disclosure({ title, subtitle, state, children, open, onToggle }: {
  title: string; subtitle: ReactNode; state: string; children: ReactNode; open?: boolean; onToggle?: () => void;
}) {
  return <details className="record" open={open}>
    <summary onClick={onToggle && ((event) => { event.preventDefault(); onToggle(); })}>
      <ChevronRight className="record-caret" size={17} /><span><strong>{title}</strong><small>{subtitle}</small></span><Status value={state} />
    </summary>
    <div className="record-body">{children}</div>
  </details>;
}

export function Table({ headings, children }: { headings: string[]; children: ReactNode }) {
  return <div className="table-wrap"><table><thead><tr>{headings.map((heading, index) => <th scope="col" key={index}>{heading}</th>)}</tr></thead><tbody>{children}</tbody></table></div>;
}

export function DecisionForm({ action, endpoint, approveLabel = 'Approve', returnLabel = 'Return' }: {
  action: Action; endpoint: string; approveLabel?: string; returnLabel?: string;
}) {
  const { errors, validate } = useFormValidation();
  return <form className="form-stack" noValidate onSubmit={(event) => {
    const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const data = formData(event);
    const body = validate(decisionSchema, { decision: button?.value ?? 'APPROVE', decision_reason: value(data, 'decision_reason') });
    if (body) void action.submit(endpoint, { ...body, decision_reason: body.decision_reason || null },
      body.decision === 'APPROVE' ? 'Approval recorded.' : body.decision === 'RETURN' ? 'Returned for review.' : 'Rejection recorded.');
  }}>
    <Field label="Decision reason" error={errors.decision_reason} hint="Required for return or rejection.">
      <textarea name="decision_reason" rows={2} placeholder="Enter the reason for your decision" />
    </Field>
    <div className="actions">
      <button className="btn primary" type="submit" value="APPROVE" disabled={action.busy}>{approveLabel}</button>
      <button className="btn secondary" type="submit" value="RETURN" disabled={action.busy}>{returnLabel}</button>
      <button className="btn secondary destructive" type="submit" value="REJECT" disabled={action.busy}>Reject</button>
    </div>
  </form>;
}

export function ConfirmButton({ label, detail, confirm, disabled, className = 'btn primary', buttonContent, confirmLabel = 'Confirm' }: {
  label: string; detail: string; confirm: () => void; disabled?: boolean; className?: string;
  buttonContent?: ReactNode; confirmLabel?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  return <>
    <button type="button" className={className} disabled={disabled} onClick={() => dialog.current?.showModal()}>{buttonContent ?? label}</button>
    <dialog ref={dialog} role="alertdialog" className="confirm-dialog" aria-labelledby={id} aria-describedby={id + '-info'}>
      <h3 id={id}>{label}</h3><p id={id + '-info'}>{detail}</p>
      <div className="actions"><button type="button" className="btn secondary" autoFocus onClick={() => dialog.current?.close()}>Cancel</button>
        <button type="button" className="btn primary" onClick={() => { dialog.current?.close(); confirm(); }}>{confirmLabel}</button></div>
    </dialog>
  </>;
}
