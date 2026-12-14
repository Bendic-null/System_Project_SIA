import type { User } from '../types/workflow';

export const API_ROOT = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api/v1';
export const SESSION_KEY = 'sia-access-token';
export interface SignInResponse { access_token: string; token_type: 'bearer'; user: User }

export async function signIn(email: string, password: string): Promise<SignInResponse> {
  const response = await fetch(`${API_ROOT}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  if (!response.ok) throw new ApiError(response.status, {});
  return response.json();
}

type ApiDetail = { error?: string; message?: string; shortfalls?: {
  material_id: string; requested_qty: string; unreserved_qty: string; eligible_batch_qty: string; shortfall_qty: string;
}[] };
type ValidationDetail = { loc: (string | number)[]; msg: string }[];

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly detail: ApiDetail | ValidationDetail) {
    super(Array.isArray(detail)
      ? detail.map(({ loc, msg }) => `${loc.slice(1).join(' › ')}: ${msg}`).join(' · ')
      : detail.message ?? `The API returned HTTP ${status}.`);
  }
  get code() { return Array.isArray(this.detail) ? undefined : this.detail.error; }
}

export function createClient(token: string, onMutation: () => void, onUnauthorized: () => void) {
  async function request<T>(path: string, options: RequestInit = {}) {
    const headers = new Headers(options.headers);
    const method = (options.method ?? 'GET').toUpperCase();
    headers.set('Authorization', `Bearer ${token}`);
    const isMutation = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(method);
    if (isMutation && !headers.has('Idempotency-Key')) {
      headers.set('Idempotency-Key', crypto.randomUUID());
    }
    if (typeof options.body === 'string' && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    let response: Response;
    try {
      response = await fetch(`${API_ROOT}${path}`, { ...options, method, headers });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      throw new Error('Could not reach the SAI API. Check that FastAPI is running on port 3000.');
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      if (response.status === 401 && !options.signal?.aborted) onUnauthorized();
      const error = new ApiError(response.status, data?.detail ?? data ?? {});
      // These responses indicate an operation was recorded, even though it returned 409.
      if (isMutation && (error.code === 'PHYSICAL_VARIANCE_BLOCKED' || error.code === 'DUPLICATE_SUBMISSION')) {
        onMutation();
      }
      if (method === 'PUT' && (error.code === 'STALE_REQUEST' || error.code === 'REVISION_ALREADY_EXISTS')) {
        onMutation();
      }
      if (error.code === 'STOCK_AVAILABLE_REDIRECT' && (method === 'POST' || method === 'PUT')) onMutation();
      if (method === 'POST' && (error.code === 'STOCK_ISSUE_UNAVAILABLE' || error.code === 'ISSUE_ALREADY_CREATED')) onMutation();
      throw error;
    }
    if (isMutation && path !== '/auth/logout') onMutation();
    return data as T;
  }

  return {
    request,
    get: <T>(path: string, signal?: AbortSignal) => request<T>(path, { signal }),
    items: async <T>(path: string, signal?: AbortSignal) =>
      (await request<{ items: T[] }>(path, { signal })).items,
    post: <T>(path: string, body: unknown = {}, key?: string) =>
      request<T>(path, { method: 'POST', body: JSON.stringify(body),
        headers: key ? { 'Idempotency-Key': key } : undefined }),
  };
}

export type ApiClient = ReturnType<typeof createClient>;
