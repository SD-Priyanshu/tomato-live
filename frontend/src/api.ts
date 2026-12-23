import type { ApiFailure } from "./types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly retryAfter: number | null;

  constructor(status: number, failure: ApiFailure, retryAfter: string | null) {
    super(failure.message || `Request failed (${status})`);
    this.name = "ApiError";
    this.status = status;
    this.code = failure.code || "REQUEST_FAILED";
    this.requestId = failure.request_id ?? null;
    this.retryAfter = retryAfter ? Number(retryAfter) : null;
  }
}

const apiBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, "") ?? "";

export function apiUrl(path: string): string {
  return `${apiBase}${path}`;
}

export async function api<T>(
  path: string,
  token?: string,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const support = path === "/api/support/ask" || /^\/api\/control\/(demo\/)?runs\/[^/]+\/ask$/.test(path);
  // Allow the control API's 28s deadline to return an error first.
  const response = await fetch(apiUrl(path), {
    ...init, headers, signal: init.signal ?? (support ? AbortSignal.timeout(32_000) : null)
  });
  if (!response.ok) {
    let failure: ApiFailure = { code: "REQUEST_FAILED", message: response.statusText };
    try {
      const body = await response.json() as { error?: ApiFailure };
      if (body.error) failure = body.error;
    } catch {
      failure = { code: "REQUEST_FAILED", message: response.statusText || "The server returned an unreadable response." };
    }
    throw new ApiError(response.status, failure, response.headers.get("Retry-After"));
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const retry = error.retryAfter && Number.isFinite(error.retryAfter)
      ? ` Retry in ${error.retryAfter} second${error.retryAfter === 1 ? "" : "s"}.`
      : "";
    return `${error.message}${retry}${error.requestId ? ` (request ${error.requestId})` : ""}`;
  }
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}
