import type { RefObject } from 'react';
import { z } from 'zod';
import { Field, qty, type FormErrors, type ViewProps } from '../components/ui';
import { useWorkspaceResource } from '../hooks/useWorkspace';
import type { PRDetail, PRLine } from '../types/workflow';
import { quantity } from '../validation/workflowSchemas';

export const maximum = (line: PRLine) => Number(line.uncovered_qty ?? line.requested_qty);

export function useSourcingLines(api: ViewProps['api'], prId: string) {
  const { data, error } = useWorkspaceResource<PRDetail>(api, prId ? `/purchase-requests/${prId}` : '', 0);
  const lines = data?.lines.filter((line) => maximum(line) > 0) ?? [];
  return { lines, message: error || (!data ? 'Loading PR quantities…' : !lines.length ? 'This request has no uncovered quantity.' : '') };
}

export function quantitySchema(lines: PRLine[]) {
  return z.array(quantity).length(lines.length).min(1).superRefine((values, ctx) => {
    lines.forEach((line, i) => {
      if (Number(values[i]) > maximum(line)) {
        ctx.addIssue({ code: 'custom', path: [i], message: `Enter at most ${qty(maximum(line))} ${line.uom}.` });
      }
    });
  });
}

// The API stores a single quote total. Add in thousandths to preserve NUMERIC(12,3) precision.
export function quantityTotal(values: (string | number)[]) {
  return values.reduce<number>((sum, value) => sum + Math.round(Number(value) * 1000), 0) / 1000;
}

// Keep editable defaults in this browser tab. The PR itself must stay unchanged.
export function rememberAmounts(id: string, lines: PRLine[], amounts: string[]) {
  const values = Object.fromEntries(lines.map((line, i) => [line.pr_line_id, amounts[i]]));
  try {
    sessionStorage.setItem(`sai-sourcing:${id}`, JSON.stringify(values));
  } catch {
    // A successful submission must still complete when browser storage is disabled.
  }
}

function savedAmounts(id: string): Record<string, string> {
  try {
    return JSON.parse(sessionStorage.getItem(`sai-sourcing:${id}`) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

interface Props {
  lines: PRLine[];
  errors: FormErrors;
  label: string;
  savedId?: string;
  quoteTotal?: number;
  firstInput?: RefObject<HTMLInputElement | null>;
}

export default function SourcingQuantities({ lines, errors, label, savedId, quoteTotal, firstInput }: Props) {
  const saved = savedId ? savedAmounts(savedId) : {};
  return lines.map((line, i) => {
    const amount = quoteTotal != null && lines.length === 1 ? quoteTotal : saved[line.pr_line_id] ?? maximum(line);
    const item = line.material_name ?? line.spec_description ?? line.item_code ?? `Item ${i + 1}`;
    return <Field key={line.pr_line_id} label={lines.length === 1 ? label : `${label} · ${item}`}
      error={errors[`amounts.${i}`]} hint={quoteTotal == null ? `Auto-filled from PR (${qty(line.requested_qty)} ${line.uom})`
        : `PR limit: ${qty(maximum(line))} ${line.uom}`}>
      <input ref={i === 0 ? firstInput : undefined} name="quoted_qty" type="number" min=".001" step=".001"
        max={maximum(line)} defaultValue={amount} readOnly={quoteTotal != null && lines.length === 1} required />
    </Field>;
  });
}
