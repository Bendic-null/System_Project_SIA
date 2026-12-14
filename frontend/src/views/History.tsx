import { DocumentLink } from '../components/DocumentLink';
import { ArrowRight } from 'lucide-react';
import { Field, Panel, Status, Table, display, type ViewProps } from '../components/ui';
import { WorkspaceQueue } from '../components/WorkspacePaginationBar';
import { useAsyncWorkspaceTable } from '../hooks/useAsyncWorkspaceTable';
import { useWorkspaceResource } from '../hooks/useWorkspace';
import { roleLabels, type Role, type User } from '../types/workflow';
import { tables } from '../types/workspaceTables';
import { formatAuditTimestamp } from '../utils/formatters';
import { documentUrl } from '../validation/workflowSchemas';

const departments = [
  ['REQUISITION', 'Requisition'], ['PURCHASING', 'Purchasing'],
  ['DELIVERY', 'Delivery & Receiving'], ['INVENTORY', 'Inventory'],
] as const;

const entities = [
  ['PR', 'Purchase request'], ['RFQ', 'Request for quotation'], ['QUOTATION', 'Quotation'],
  ['PO', 'Purchase order'], ['GR', 'Goods receipt'], ['INVOICE', 'Invoice'],
  ['ISSUE', 'Stock issue'], ['DISPUTE', 'Dispute'], ['REPLENISHMENT', 'Replenishment'],
  ['COMPLIANCE_UPLOAD', 'Compliance upload'],
] as const;

const adminTable = { ...tables.history, filters: [...tables.history.filters, 'user_id', 'role_filter'] } as const;

interface HistoryEntry {
  event_id: string;
  document_number: string;
  entity_type: string;
  department: string | null;
  cost_center_code: string | null;
  cost_center_name: string | null;
  from_status: string | null;
  to_status: string | null;
  actor_name: string | null;
  actor_email: string | null;
  actor_role: Role | null;
  reason_code: string | null;
  evidence_url: string | null;
  created_at: string;
}

export default function History({ api, user, revision }: Pick<ViewProps, 'api' | 'user' | 'revision'>) {
  const admin = user.role === 'ADMIN';
  const config = admin ? adminTable : tables.history;
  const table = useAsyncWorkspaceTable<HistoryEntry>(api, config, undefined, revision);
  const { filters, setFilter } = table;
  const directory = useWorkspaceResource<{ items: User[] }>(api, admin ? '/master-data/users?audit_scope=true' : '', revision);
  return <Panel title="Audit trail" action={<span className="tag">
    {admin ? 'All users' : roleLabels[user.role]}
  </span>}>
    <WorkspaceQueue table={table} config={config} placeholder="Document reference or notes" filters={<>
      <Field label="Department"><select value={filters.department_filter} onChange={(event) => setFilter('department_filter', event.target.value)}>
        <option value="">All departments</option>
        {admin && <option value="SYSTEM">System Administration</option>}
        {departments.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
      </select></Field>
      <Field label="Entity"><select value={filters.entity_type} onChange={(event) => setFilter('entity_type', event.target.value)}>
        <option value="">All entities</option>
        {admin && <><option value="AUTH">Authentication</option><option value="USER">User account</option></>}
        {entities.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
      </select></Field>
      <Field label="From"><input type="date" value={filters.date_from} max={filters.date_to || undefined}
        onChange={(event) => setFilter('date_from', event.target.value)} /></Field>
      <Field label="To"><input type="date" value={filters.date_to} min={filters.date_from || undefined}
        onChange={(event) => setFilter('date_to', event.target.value)} /></Field>
      {admin && <>
        <Field label="Filter by User" error={directory.error}><select value={filters.user_id}
          onChange={(event) => setFilter('user_id', event.target.value)}>
          <option value="">All users</option>
          {directory.data?.items.map((actor) => <option key={actor.user_id} value={actor.user_id}>{actor.full_name} · {actor.email}</option>)}
        </select></Field>
        <Field label="Filter by Role"><select value={filters.role_filter} onChange={(event) => setFilter('role_filter', event.target.value)}>
          <option value="">All roles</option>
          {Object.entries(roleLabels).map(([role, label]) => <option key={role} value={role}>{label}</option>)}
        </select></Field>
      </>}
    </>}>
      <Table headings={['Date & Time', 'Reference #', 'Department', 'Lifecycle Transition', 'Performed By', 'Notes / Evidence']}>
        {table.items.map((entry) => {
          const evidence = documentUrl.safeParse(entry.evidence_url);
          const assignmentOnly = entry.entity_type === 'ISSUE' && entry.to_status === 'READY_TO_PICK'
            && entry.cost_center_code && entry.reason_code?.startsWith('{"cost_center_id":');
          const note = assignmentOnly ? null : entry.reason_code;
          return <tr key={entry.event_id}>
            <td className="whitespace-nowrap tabular-nums"><time dateTime={entry.created_at}>{formatAuditTimestamp(entry.created_at)}</time></td>
            <td><strong className="mono break-all">{entry.document_number}</strong>
              <small className="block text-slate-600">{entities.find(([code]) => code === entry.entity_type)?.[1] ?? display(entry.entity_type)}</small>
            </td>
            <td>{entry.department ?? '—'}
              {entry.cost_center_code && <small className="block text-slate-600">
                {[entry.cost_center_code, entry.cost_center_name].filter(Boolean).join(' · ')}
              </small>}
            </td>
            <td><div className="flex flex-wrap items-center gap-1.5">
              {entry.from_status && entry.from_status !== 'NONE' && <>
                <Status value={entry.from_status} /><ArrowRight size={14} aria-label="to" />
              </>}
              {entry.to_status ? <Status value={entry.to_status} /> : '—'}
            </div></td>
            <td><div className="grid justify-items-start gap-1">
              <span>{entry.actor_name ?? '—'}</span>
              {entry.actor_role && <span className="tag">{roleLabels[entry.actor_role] ?? display(entry.actor_role)}</span>}
              {admin && entry.actor_email && <small>{entry.actor_email}</small>}
            </div></td>
            <td className="max-w-64 wrap-anywhere">
              {note && <p>{note}</p>}
              {evidence.success && <DocumentLink href={evidence.data}>View evidence</DocumentLink>}
              {!note && !evidence.success && '—'}
            </td>
          </tr>;
        })}
      </Table>
    </WorkspaceQueue>
  </Panel>;
}
