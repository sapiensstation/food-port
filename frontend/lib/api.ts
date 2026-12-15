const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api';

/**
 * Which portal a request belongs to. The vendor portal and the admin console are
 * signed in independently and may be open on the same device — a booth tablet the
 * manager also uses. They previously shared a single `fv_token` key, so signing into
 * one overwrote the other's token and signing out of either cleared both.
 */
export type AuthScope = 'admin' | 'vendor';

const TOKEN_KEYS: Record<AuthScope, string> = {
  admin: 'fv_admin_token',
  vendor: 'fv_vendor_token',
};

/** Admin console routes carry the admin token; everything else is the vendor portal. */
export function scopeForEndpoint(endpoint: string): AuthScope {
  return endpoint.startsWith('/admin') ? 'admin' : 'vendor';
}

export function getToken(scope: AuthScope): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(TOKEN_KEYS[scope]);
}

export function setToken(token: string, scope: AuthScope): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(TOKEN_KEYS[scope], token);
}

export function clearToken(scope: AuthScope): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(TOKEN_KEYS[scope]);
}

export interface ApiOptions extends RequestInit {
  /** Override the portal whose token is sent. Defaults to the endpoint's own scope. */
  scope?: AuthScope;
}

function buildRequest(endpoint: string, options?: ApiOptions): RequestInit {
  const { scope, ...init } = options ?? {};
  const token = getToken(scope ?? scopeForEndpoint(endpoint));
  return {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  };
}

export async function apiFetch<T>(endpoint: string, options?: ApiOptions): Promise<T> {
  const res = await fetch(`${API_BASE}${endpoint}`, buildRequest(endpoint, options));
  const data = await res.json();
  if (!res.ok || !data.success) {
    throw new Error(data.error?.message ?? 'API error');
  }
  return data.data as T;
}

export async function apiPost<T>(endpoint: string, body: unknown, options?: ApiOptions): Promise<T> {
  return apiFetch<T>(endpoint, {
    ...options,
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function apiPatch<T>(endpoint: string, body: unknown, options?: ApiOptions): Promise<T> {
  return apiFetch<T>(endpoint, {
    ...options,
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

export async function apiPut<T>(endpoint: string, body: unknown, options?: ApiOptions): Promise<T> {
  return apiFetch<T>(endpoint, {
    ...options,
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

export async function apiDelete<T>(endpoint: string, options?: ApiOptions): Promise<T> {
  return apiFetch<T>(endpoint, { ...options, method: 'DELETE' });
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  total_pages: number;
  has_next: boolean;
  has_prev: boolean;
}

export async function apiFetchPaginated<T>(
  endpoint: string,
  options?: ApiOptions,
): Promise<{ data: T; meta: PaginationMeta }> {
  const res = await fetch(`${API_BASE}${endpoint}`, buildRequest(endpoint, options));
  const json = await res.json();
  if (!res.ok || !json.success) {
    throw new Error(json.error?.message ?? 'API error');
  }
  return { data: json.data as T, meta: json.meta as PaginationMeta };
}
