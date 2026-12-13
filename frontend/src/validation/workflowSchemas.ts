import { z } from 'zod';
import { isCurrentNeededBy, neededByError } from './neededBy';

export const uuid = z.uuid({ error: 'Choose an option.' });
export const dateValue = z.iso.date({ error: 'Choose a valid date.' });
export const requiredText = z.string().trim().min(1, 'Enter a value.');
export const documentUrl = z.string().trim().regex(/^https?:\/\/[^\s]+$/, 'Enter an http or https URL.');
export const optionalUrl = z.union([z.literal('').transform(() => undefined), documentUrl]);
export const decimal = z.string().trim().regex(/^\d+(?:\.\d{1,3})?$/, 'Enter a quantity with up to 3 decimal places.')
  .refine((value) => Number(value) <= 999999999.999, 'Quantity is too large.');
export const quantity = decimal.refine((value) => Number(value) > 0, 'Quantity must be greater than zero.');
export const nonnegativeInteger = z.string().trim().regex(/^\d+$/, 'Enter a whole number of zero or more.')
  .refine((value) => Number(value) <= 2147483647, 'Enter a smaller value.').transform(Number);
export const price = (places: number) => z.string().trim()
  .regex(new RegExp(`^\\d+(?:\\.\\d{1,${places}})?$`), `Enter an amount with up to ${places} decimal places.`)
  .refine((value) => Number(value) > 0 && Number(value) < 10 ** (14 - places), 'Enter a positive amount in range.');

export const decisionSchema = z.object({
  decision: z.enum(['APPROVE', 'RETURN', 'REJECT']),
  decision_reason: z.string().trim(),
}).superRefine(({ decision, decision_reason }, ctx) => {
  if (decision !== 'APPROVE' && decision_reason.length < 10) {
    ctx.addIssue({ code: 'custom', path: ['decision_reason'], message: 'Enter at least 10 characters.' });
  }
});

export const prLineSchema = z.object({
  item_type: z.enum(['STANDARD', 'NON_STANDARD']),
  material_id: z.string(),
  spec_description: z.string().trim(),
  requested_qty: quantity,
  uom: requiredText,
  food_safety_doc_url: optionalUrl,
}).superRefine((line, ctx) => {
  if (line.item_type === 'STANDARD' && !uuid.safeParse(line.material_id).success) {
    ctx.addIssue({ code: 'custom', path: ['material_id'], message: 'Select a catalog item.' });
  }
  if (line.item_type === 'NON_STANDARD' && line.spec_description.length < 20) {
    ctx.addIssue({ code: 'custom', path: ['spec_description'], message: 'Describe the item in at least 20 characters.' });
  }
});

export const duplicateRequestItemMessage = 'This item is already added to your request. Duplicate entries are not allowed—please modify the quantity directly in the selected item list instead.';

export const costCenterMaterialMessage = 'Selected material has no cost center assignment at this site.';

export const createPrSchema = z.object({
  site_id: uuid,
  needed_by_date: dateValue.refine(isCurrentNeededBy, neededByError),
  purpose: z.string().trim().min(10, 'Enter a purpose of at least 10 characters.'),
  lines: z.array(prLineSchema).min(1),
}).superRefine(({ lines }, ctx) => {
  const materials = new Set<string>();
  lines.forEach((line, index) => {
    if (!line.material_id) return;
    if (materials.has(line.material_id)) {
      ctx.addIssue({ code: 'custom', path: ['lines', index, 'material_id'], message: duplicateRequestItemMessage });
    }
    materials.add(line.material_id);
  });
});
export const submitPrSchema = z.object({
  is_urgent: z.boolean(), urgency_reason: z.string().trim(), confirm_additional_need: z.boolean(),
}).superRefine(({ is_urgent, urgency_reason }, ctx) => {
  if (is_urgent && urgency_reason.length < 15) {
    ctx.addIssue({ code: 'custom', path: ['urgency_reason'], message: 'Enter at least 15 characters.' });
  }
});

export function localDate(offsetDays = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}
