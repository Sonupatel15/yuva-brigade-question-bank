// API client: same-origin fetch with HttpOnly cookies, the CSRF header, the spec 17.1 error
// format and transparent refresh when the access token expires (spec 9.2).

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: unknown;
  readonly requestId: string | undefined;

  constructor(status: number, code: string, message: string, details?: unknown, requestId?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }

  fieldErrors(): Record<string, string> {
    const out: Record<string, string> = {};
    if (Array.isArray(this.details)) {
      for (const d of this.details as Array<{ field?: string; message?: string }>) {
        if (d.field && d.message && !out[d.field]) out[d.field] = d.message;
      }
    }
    return out;
  }
}

const BASE = "/api/v1";
let refreshing: Promise<boolean> | null = null;
let onSessionLost: (() => void) | null = null;

export function setSessionLostHandler(fn: () => void): void {
  onSessionLost = fn;
}

async function parseError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as { error?: { code: string; message: string; details?: unknown; requestId?: string } };
    if (body.error) return new ApiError(res.status, body.error.code, body.error.message, body.error.details, body.error.requestId);
  } catch {
    /* not JSON */
  }
  return new ApiError(res.status, "internal", res.status === 0 ? "Network error" : `Request failed (${res.status})`);
}

async function refreshSession(): Promise<boolean> {
  if (!refreshing) {
    refreshing = fetch(`${BASE}/auth/refresh`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "X-Requested-With": "qp-web" },
    })
      .then((r) => r.ok)
      .catch(() => false)
      .finally(() => {
        setTimeout(() => (refreshing = null), 0);
      });
  }
  return refreshing;
}

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { "X-Requested-With": "qp-web", Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return fetch(BASE + path, {
    method,
    credentials: "same-origin",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await send(method, path, body);
  } catch {
    throw new ApiError(0, "network", "Network error. Check your connection and try again.");
  }
  if (res.status === 401 && !path.startsWith("/auth/login")) {
    const err = await parseError(res);
    if (err.code === "token_expired" && (await refreshSession())) {
      res = await send(method, path, body);
    } else {
      if (!path.startsWith("/auth/") && !path.startsWith("/attempts") && !path.startsWith("/join")) onSessionLost?.();
      throw err;
    }
  }
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const get = <T,>(path: string): Promise<T> => api<T>("GET", path);
export const post = <T,>(path: string, body?: unknown): Promise<T> => api<T>("POST", path, body ?? {});
export const patch = <T,>(path: string, body: unknown): Promise<T> => api<T>("PATCH", path, body);
export const put = <T,>(path: string, body: unknown): Promise<T> => api<T>("PUT", path, body);
export const del = <T,>(path: string): Promise<T> => api<T>("DELETE", path);

export function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "" && v !== false) p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return "Something went wrong";
}
