import { useEffect, useState } from 'react';
import type { ApiClient } from '../api/client';
import type { CatalogItem, Site, Supplier, User } from '../types/workflow';

export interface Workspace {
  users: User[];
  sites: Site[];
  suppliers: Supplier[];
}

export function useWorkspaceResource<T>(api: ApiClient, path: string, revision: number) {
  const [result, setResult] = useState<{ path: string; data: T }>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    setError('');
    api.get<T>(path, controller.signal).then((data) => {
      if (!controller.signal.aborted) setResult({ path, data });
    }).catch((cause: Error) => {
      if (!controller.signal.aborted) setError(cause.message);
    });
    return () => controller.abort();
  }, [api, path, revision]);
  return { data: result?.path === path ? result.data : undefined, error };
}

export function useWorkspace(api: ApiClient, revision: number, connectionAttempt: number, role: User['role']) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [error, setError] = useState('');
  const catalog = useWorkspaceResource<{ items: CatalogItem[] }>(api, '/master-data/catalog', revision);
  useEffect(() => {
    const controller = new AbortController();
    const get = <T,>(path: string) => api.items<T>(path, controller.signal);
    setError('');
    Promise.all([
      role === 'STOCKROOM' ? get<User>('/master-data/users') : [],
      get<Site>('/master-data/sites'),
      role === 'PROCUREMENT_SPEC' || role === 'STRATEGIC_LEAD' ? get<Supplier>('/master-data/suppliers') : [],
    ]).then(([users, sites, suppliers]) => {
      if (!controller.signal.aborted) setWorkspace({ users, sites, suppliers });
    }).catch((cause: Error) => {
      if (!controller.signal.aborted) setError(cause.message);
    });
    return () => controller.abort();
  }, [api, connectionAttempt, role]);
  return { workspace, catalog: catalog.data?.items ?? [], error: error || catalog.error };
}
