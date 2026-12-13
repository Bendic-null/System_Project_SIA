import { Field } from './ui';
import { todayAtSite } from '../validation/neededBy';

export function NeededByField({ value, onChange, error }: {
  value: string; onChange: (value: string) => void; error?: string;
}) {
  return <Field label="Needed by" className="max-w-56" error={error}>
    <input type="date" min={todayAtSite()} value={value} onChange={(event) => onChange(event.target.value)} />
  </Field>;
}
