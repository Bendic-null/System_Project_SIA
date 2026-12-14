import { useLayoutEffect, useRef, useState } from 'react';
import { ApiError, type ApiClient } from '../api/client';
import type { Role, User } from '../types/workflow';
import { canView, resolveView, ROLE_NAV_CONFIG } from './roleNavigation';
import { navigateWorkspace, useWorkspaceLocation, type Department } from './workspaceLocation';

// Never mount a protected view while resolving a role change or invalid deep link.
export function useGuardedRoute(user: User | undefined, siteId: string | undefined, api: ApiClient) {
  const search = useWorkspaceLocation();
  const route = user && resolveView(user.role, new URLSearchParams(search));
  useLayoutEffect(() => {
    if (!user || !siteId || route) return;
    const { landing } = ROLE_NAV_CONFIG[user.role];
    if (landing.tab !== 'purchasing') {
      navigateWorkspace(landing, true);
      return;
    }
    const controller = new AbortController();
    const openPurchasing = (urgent: boolean) => {
      if (!controller.signal.aborted && window.location.search === search) {
        navigateWorkspace(urgent ? { tab: 'purchasing', subtab: 'urgent' } : landing, true);
      }
    };
    api.get<{ pagination: { total_count: number } }>(
      `/purchase-requests/purchasing-review?site_id=${siteId}&page_size=5`, controller.signal,
    ).then((page) => openPurchasing(page.pagination.total_count > 0)).catch(() => openPurchasing(false));
    return () => controller.abort();
  }, [api, route, search, siteId, user]);
  return route;
}

interface Gate {
  roles: Role[];
  status?: string;
  statuses?: string[];
  owner?: string;
  otherActor?: string;
  version?: number;
  expectedVersion?: number;
}

const PR_SUBMIT = { roles: ['REQUESTOR'], statuses: ['DRAFT', 'RETURNED'] } satisfies Pick<Gate, 'roles' | 'statuses'>;

export function useWorkflowGuard(user: User) {
  return {
    canView: (tab: Department, subtab?: string) => canView(user.role, tab, subtab),
    canAct: (permission: Gate | 'PR_SUBMIT', context?: { status: string; owner: string }) => {
      if (user.role === 'ADMIN') return false;
      if (permission === 'PR_SUBMIT' && !context) return false;
      const gate: Gate = permission === 'PR_SUBMIT' ? { ...PR_SUBMIT, ...context } : permission;
      return gate.roles.includes(user.role)
        && (!gate.statuses || gate.statuses.includes(gate.status ?? ''))
        && (!gate.owner || gate.owner === user.user_id)
        && (!gate.otherActor || gate.otherActor !== user.user_id)
        && (gate.expectedVersion === undefined || gate.version === gate.expectedVersion);
    },
  };
}

export function useAction(api: ApiClient) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [success, setSuccess] = useState('');
  const pending = useRef(false);
  const attempt = useRef<{ signature: string; key: string } | null>(null);

  async function submit<T>(path: string, body: unknown, message: string | ((value: T) => string),
    onSuccess?: (value: T) => void, method: 'POST' | 'PUT' | 'DELETE' = 'POST') {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    setSuccess('');
    const signature = JSON.stringify([method, path, body]);
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() };
    try {
      const result = method === 'POST' ? await api.post<T>(path, body, attempt.current.key) : await api.request<T>(path, {
        method, body: JSON.stringify(body), headers: { 'Idempotency-Key': attempt.current.key },
      });
      attempt.current = null;
      setSuccess(typeof message === 'string' ? message : message(result));
      onSuccess?.(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error(String(cause)));
      if (cause instanceof ApiError
        && (cause.code === 'PHYSICAL_VARIANCE_BLOCKED' || cause.code === 'DUPLICATE_SUBMISSION')) {
        attempt.current = null;
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return { busy, error, success, submit, clearFeedback: () => { setError(null); setSuccess(''); } };
}
