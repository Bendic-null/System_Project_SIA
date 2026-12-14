import { useState, type ReactNode } from 'react';
import {
  BadgeCheck, Building2, CalendarDays, CircleCheck, KeyRound, Mail, MapPin,
  ShieldCheck, UserRound, UserRoundPlus, type LucideIcon,
} from 'lucide-react';
import type { ApiClient } from '../api/client';
import { useWorkspaceResource } from '../hooks/useWorkspace';
import type { AccountProfile, User } from '../types/workflow';
import { formatAuditTimestamp, initials } from '../utils/formatters';

function Detail({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  return <div className="min-w-0 bg-white px-5 py-5 sm:px-6">
    <dt className="flex items-center gap-2 text-xs font-medium text-slate-500">
      <Icon size={15} aria-hidden="true" />{label}
    </dt>
    <dd className="mt-2 text-sm font-semibold wrap-anywhere text-slate-900">{children}</dd>
  </div>;
}

export default function Profile({ api, user }: { api: ApiClient; user: User }) {
  const [attempt, setAttempt] = useState(0);
  const { data, error } = useWorkspaceResource<AccountProfile>(api, '/auth/me', attempt);
  if (error || (data && data.user_id !== user.user_id)) {
    return <div role="alert" className="notice danger">
      Unable to load your profile.
      <button className="btn secondary" onClick={() => setAttempt(n => n + 1)}>Retry</button>
    </div>;
  }
  if (!data) return <div role="status" className="loading-stack" aria-label="Loading profile"><div /><div /></div>;

  const site = [data.assigned_site_code, data.assigned_site_name].filter(Boolean).join(' · ');
  const status = data.is_active ? 'Active' : 'Inactive';
  return <section aria-label="Your profile" className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
    <div className="flex flex-wrap items-center gap-4 border-b border-slate-200 bg-linear-to-r from-[#edf7ef] to-white p-5 sm:p-7">
      <div aria-hidden="true" className="grid size-16 shrink-0 place-items-center rounded-full bg-[#20513b] text-xl font-bold text-white ring-4 ring-white">
        {initials(data.full_name)}
      </div>
      <div className="min-w-0 flex-1 basis-44">
        <h2 className="text-xl font-bold wrap-anywhere">{data.full_name}</h2>
        <p className="mt-1 text-sm wrap-anywhere text-slate-600">{data.email}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
        <span className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-slate-700">{data.role_label}</span>
        <span className={'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 ' + (data.is_active
          ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-slate-200 bg-slate-100 text-slate-600')}>
          {data.is_active && <CircleCheck aria-hidden="true" size={14} />}{status}
        </span>
      </div>
    </div>
    <dl className="grid gap-px bg-slate-200 md:grid-cols-2">
      <Detail label="Full Name" icon={UserRound}>{data.full_name}</Detail>
      <Detail label="Work Login Identifier" icon={Mail}>{data.email}</Detail>
      <Detail label="Assigned Role" icon={KeyRound}>
        <span className="flex flex-wrap items-center gap-2">{data.role_label}
          <code className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs text-slate-600">{data.role}</code>
        </span>
      </Detail>
      <Detail label="Department / Cost Center Scope" icon={Building2}>{data.department_scope}</Detail>
      <Detail label="Assigned Site" icon={MapPin}>{site || 'Not assigned'}</Detail>
      <Detail label="Account Status" icon={BadgeCheck}>{status}</Detail>
      <Detail label="Date Created" icon={CalendarDays}>
        {data.created_at ? <time dateTime={data.created_at}>{formatAuditTimestamp(data.created_at)}</time> : 'Not recorded'}
      </Detail>
      <Detail label="Created By" icon={UserRoundPlus}>{data.created_by_name ?? 'Not recorded'}</Detail>
    </dl>
    <footer className="flex items-start gap-2.5 border-t border-slate-200 bg-slate-50 px-5 py-4 text-xs leading-5 text-slate-600 sm:px-6">
      <ShieldCheck size={17} aria-hidden="true" className="mt-0.5 shrink-0 text-emerald-800" />
      Only basic non-sensitive account metadata is displayed. Contact your System Administrator for role or site scope updates.
    </footer>
  </section>;
}
