/**
 * Typed fetch wrapper. One place attaches the bearer token, parses errors into `ApiError`, and
 * tells the auth store when the server says 401 so the router can send the user to the login page
 * without a full reload. Paths are relative to the API origin (`VITE_API_URL`, empty for same
 * origin), so the same build works behind nginx and behind the Vite dev proxy.
 */
import i18n from "@/i18n";
import { isUnavailableStatus, reasonOf } from "@/lib/availability";
import { useAuthStore } from "@/stores/auth";
import { useAvailabilityStore } from "@/stores/availability";

export class ApiError extends Error {
  status: number;
  detail: unknown;

  constructor(status: number, detail: unknown, message?: string) {
    super(message ?? ApiError.describe(status, detail));
    this.status = status;
    this.detail = detail;
  }

  static describe(status: number, detail: unknown): string {
    // a gateway error during a deploy or an outage says what is going on, not "status 502"
    if (isUnavailableStatus(status))
      return reasonOf(status, detail) === "updating"
        ? i18n.t("Protect is being updated; this tries again in a moment.")
        : i18n.t(
            "The server does not answer at the moment; this tries again in a moment.",
          );
    if (status === 0)
      return i18n.t(
        "No connection to the server; this tries again in a moment.",
      );
    if (typeof detail === "string") return detail;
    if (detail && typeof detail === "object" && "message" in detail) {
      return String((detail as { message: unknown }).message);
    }
    if (Array.isArray(detail)) {
      return detail
        .map((d) =>
          d && typeof d === "object" && "msg" in d
            ? String((d as { msg: unknown }).msg)
            : String(d),
        )
        .join("; ");
    }
    return `Request failed with status ${status}`;
  }
}

const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? "";

async function errorDetail(response: Response): Promise<unknown> {
  try {
    return ((await response.json()) as { detail?: unknown }).detail ?? null;
  } catch {
    return response.text().catch(() => null);
  }
}

type Query = Record<
  string,
  string | number | boolean | string[] | null | undefined
>;

export interface RequestOptions {
  query?: Query;
  body?: unknown;
  form?: Record<string, string>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Skip the 401 handling, for the login call itself. */
  anonymous?: boolean;
}

/** The availability store hears every answer (decision D329): a gateway status or a failed
 * connection marks the server unavailable, any other answer marks it back. An aborted request
 * says nothing. A failed connection becomes an `ApiError` with status 0. */
async function noteAvailability(
  pending: Promise<Response>,
  signal?: AbortSignal,
): Promise<Response> {
  const availability = useAvailabilityStore.getState();
  let response: Response;
  try {
    response = await pending;
  } catch (error) {
    if (signal?.aborted) throw error;
    availability.markUnavailable("unreachable");
    throw new ApiError(0, null);
  }
  if (isUnavailableStatus(response.status)) {
    availability.markUnavailable(
      reasonOf(response.status, await peekDetail(response)),
    );
  } else {
    availability.markAvailable();
  }
  return response;
}

async function peekDetail(response: Response): Promise<unknown> {
  try {
    return await response.clone().json();
  } catch {
    return null;
  }
}

function buildUrl(path: string, query?: Query): string {
  const url = new URL(BASE + path, window.location.origin);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (Array.isArray(value))
        for (const item of value) url.searchParams.append(key, item);
      else if (value !== undefined && value !== null && value !== "")
        url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

async function request<T>(
  method: string,
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...options.headers,
  };
  // the server translates its own texts by this (decision D240)
  if (i18n.language) headers["Accept-Language"] = i18n.language;
  const token = useAuthStore.getState().token;
  if (token && !options.anonymous) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (options.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(options.form).toString();
  } else if (options.body instanceof FormData) {
    body = options.body;
  } else if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const response = await noteAvailability(
    fetch(buildUrl(path, options.query), {
      method,
      headers,
      body,
      signal: options.signal,
    }),
    options.signal,
  );
  if (response.status === 401 && !options.anonymous) {
    useAuthStore.getState().expire();
  }
  if (!response.ok) {
    throw new ApiError(response.status, await errorDetail(response));
  }
  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json"))
    return (await response.json()) as T;
  return (await response.arrayBuffer()) as T;
}

export const api = {
  get: <T>(path: string, options?: RequestOptions) =>
    request<T>("GET", path, options),
  post: <T>(path: string, options?: RequestOptions) =>
    request<T>("POST", path, options),
  put: <T>(path: string, options?: RequestOptions) =>
    request<T>("PUT", path, options),
  patch: <T>(path: string, options?: RequestOptions) =>
    request<T>("PATCH", path, options),
  delete: <T>(path: string, options?: RequestOptions) =>
    request<T>("DELETE", path, options),
};

/** WebSocket URL for a project stream, same origin as the API. */
export function wsUrl(projectId: string, token: string): string {
  const base = new URL(BASE || window.location.origin, window.location.origin);
  const protocol = base.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${base.host}/api/v1/ws/projects/${projectId}?token=${encodeURIComponent(token)}`;
}

/** A binary the API serves with the bearer token (a picture), as a blob; null when there is none. */
export async function fetchBlob(path: string): Promise<Blob | null> {
  const token = useAuthStore.getState().token;
  const response = await fetch(buildUrl(path), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (response.status === 404) return null;
  if (!response.ok)
    throw new ApiError(response.status, await errorDetail(response));
  return response.blob();
}

/** Download a file that needs the bearer token: fetch it, then hand the browser a blob link. */
export async function downloadFile(
  path: string,
  fallbackName: string,
  query?: Query,
): Promise<void> {
  const token = useAuthStore.getState().token;
  const response = await fetch(buildUrl(path, query), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok)
    throw new ApiError(response.status, await errorDetail(response));
  const disposition = response.headers.get("content-disposition") ?? "";
  // the UTF-8 name first (RFC 6266), so "Kempen Broek é.zip" keeps its é
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  const name = encoded
    ? decodeURIComponent(encoded)
    : (/filename="([^"]+)"/.exec(disposition)?.[1] ?? fallbackName);
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}
