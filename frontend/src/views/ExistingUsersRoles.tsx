import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ShieldCheck, UserPlus } from 'lucide-react';
import { ApiError, type ApiClient } from '../api/client';
import { Field, Panel, Table, formData, value, type ViewProps } from '../components/ui';
import { WorkspaceQueue } from '../components/WorkspacePaginationBar';
import { useAsyncWorkspaceTable } from '../hooks/useAsyncWorkspaceTable';
import { tables } from '../types/workspaceTables';
import { roleLabels, type User } from '../types/workflow';
import { formatAuditTimestamp } from '../utils/formatters';

interface Account extends User {
  is_active: boolean;
  created_at: string;
  created_by_name: string | null;
}

const config = tables.users;
const roles = Object.entries(roleLabels);
const passwordHint = 'Use 12–256 characters with uppercase and lowercase letters, a number and a symbol.';

function UserForm({ api, account, close, saved }: {
  api: ApiClient; account: Account | null; close: () => void; saved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const primary = account?.role === 'ADMIN';
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    const data = formData(event);
    const name = value(data, 'full_name').trim();
    const password = value(data, 'password');
    const role = value(data, 'role');
    if (!name) return setError('Enter the full name.');
    if (password && ![/\p{Lu}/u, /\p{Ll}/u, /\p{Nd}/u, /[^\p{L}\p{N}\s]/u].every(rule => rule.test(password))) {
      return setError(passwordHint);
    }
    const changes: Record<string, string | boolean> = {};
    if (name !== account?.full_name) changes.full_name = name;
    if (!primary && role !== account?.role) changes.role = role;
    if (password) changes.password = password;
    if (!account) changes.email = value(data, 'email').trim().toLowerCase();
    else if (!primary && data.has('is_active') !== account.is_active) changes.is_active = data.has('is_active');
    if (!Object.keys(changes).length) return close();
    setBusy(true);
    setError('');
    try {
      await api.request(account ? '/admin/users/' + account.user_id : '/admin/users', {
        method: account ? 'PATCH' : 'POST', body: JSON.stringify(changes),
      });
      saved();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Unable to save the account. Check your connection.');
      setBusy(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby="account-heading" className="confirm-dialog w-full"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <h2 id="account-heading" className="text-lg font-bold">{account ? 'Edit User / Role' : 'Create User'}</h2>
    <p className="flex gap-2 rounded-lg bg-slate-100 p-3 text-xs text-slate-700">
      <ShieldCheck size={16} className="shrink-0" />Security Policy: Additional System Administrator accounts cannot be created.
    </p>
    <form onSubmit={submit}>
      <fieldset className="grid gap-4" disabled={busy}>
        <Field label="Full name"><input name="full_name" defaultValue={account?.full_name} required maxLength={150} /></Field>
        <Field label="Email"><input name="email" type="email" defaultValue={account?.email} autoComplete="off"
          required readOnly={!!account} maxLength={254} /></Field>
        <Field label="Assigned Role">{primary
          ? <input readOnly value={roleLabels.ADMIN} />
          : <select name="role" defaultValue={account?.role ?? ''} required>
            <option value="" disabled>Choose a role</option>
            {roles.filter(([code]) => code !== 'ADMIN').map(([code, label]) => <option key={code} value={code}>{label}</option>)}
          </select>}
        </Field>
        {account && !primary && <label className="flex items-center gap-2 font-medium">
          <input type="checkbox" name="is_active" defaultChecked={account.is_active} /> Active account
        </label>}
        <Field label={account ? 'New password (optional)' : 'Password'}
          hint={passwordHint + (primary ? ' Changing your password will sign you out.' : '')}>
          <input name="password" type="password" required={!account} autoComplete="new-password" minLength={12} maxLength={256} />
        </Field>
        {error && <div role="alert" className="notice danger">{error}</div>}
        <div className="actions">
          <button type="button" className="btn secondary" onClick={close}>Cancel</button>
          <button className="btn primary">{busy ? 'Saving…' : account ? 'Save Changes' : 'Create User'}</button>
        </div>
      </fieldset>
    </form>
  </dialog>;
}

export default function ExistingUsersRoles({ api, revision, user, refreshProfile }: ViewProps & { refreshProfile: () => void }) {
  const table = useAsyncWorkspaceTable<Account>(api, config, undefined, revision);
  const [editor, setEditor] = useState<Account | null>();
  const [notice, setNotice] = useState('');
  function open(account: Account | null) {
    setNotice('');
    setEditor(account);
  }
  return <Panel title="User directory" action={<button className="btn primary" onClick={() => open(null)}>
    <UserPlus size={16} />Create User
  </button>}>
    {notice && <div className="notice success" role="status">{notice}</div>}
    <WorkspaceQueue table={table} config={config} placeholder="Search by name or email" filters={
      <Field label="Filter by Role"><select value={table.filters.role_filter} onChange={e => table.setFilter('role_filter', e.target.value)}>
        <option value="">All roles</option>
        {roles.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
      </select></Field>
    }>
      <Table headings={['User / Login Identifier', 'Assigned Role', 'Status', 'Date Created', 'Created By', 'Actions']}>
        {table.items.map(row => <tr key={row.user_id}>
          <td className="min-w-48 wrap-anywhere"><strong>{row.full_name}</strong><small className="block">{row.email}</small></td>
          <td><span className="tag">{roleLabels[row.role]}</span></td>
          <td><span className={row.is_active ? 'tag bg-emerald-50! text-emerald-800!' : 'tag'}>{row.is_active ? 'Active' : 'Inactive'}</span></td>
          <td className="tabular-nums"><time dateTime={row.created_at}>{formatAuditTimestamp(row.created_at)}</time></td>
          <td>{row.created_by_name ?? 'System'}</td>
          <td><button className="btn secondary small" onClick={() => open(row)}>Edit User / Role</button></td>
        </tr>)}
      </Table>
    </WorkspaceQueue>
    {editor !== undefined && <UserForm api={api} account={editor} close={() => setEditor(undefined)} saved={() => {
      setEditor(undefined);
      setNotice(editor ? 'User updated.' : 'User created.');
      if (!editor) table.clearFilters();
      if (editor?.user_id === user.user_id) refreshProfile();
    }} />}
  </Panel>;
}
