import { CONNECTION_BOOT_TIMEOUT_MS } from "@/lib/connection-boot";
import {
  ensureSupabaseTransportProbe,
  rewriteSupabaseRequestUrl,
} from "@/lib/supabase-transport";

/** Default cap for auth/REST via browser Supabase clients (matches boot UI). */
export const SUPABASE_FETCH_TIMEOUT_MS = CONNECTION_BOOT_TIMEOUT_MS;

/** Storage uploads/downloads may legitimately exceed the boot window. */
export const SUPABASE_UPLOAD_FETCH_TIMEOUT_MS = 120_000;

/**
 * Fetch wrapper for `createClient({ global: { fetch } })`.
 * - Rewrites `/sb` ↔ direct Supabase origin from the sticky transport probe.
 * - Aborts hung auth/REST calls so gates can show «Повторить».
 * - Longer budget for Storage object writes (photo uploads).
 * - Never auto-retries a request on the alternate transport (no duplicate POSTs).
 */
export function createSupabaseFetch(
  defaultTimeoutMs = SUPABASE_FETCH_TIMEOUT_MS,
): typeof fetch {
  return async (input, init) => {
    // Non-blocking: prefer /sb until the short probe settles.
    void ensureSupabaseTransportProbe();

    const originalUrl = requestUrl(input);
    const rewrittenUrl = rewriteSupabaseRequestUrl(originalUrl);
    const nextInput = replaceRequestUrl(input, rewrittenUrl);

    const method = (init?.method ?? requestMethod(input) ?? "GET").toUpperCase();
    const timeoutMs = isStorageObjectMutation(rewrittenUrl, method, init?.body)
      ? SUPABASE_UPLOAD_FETCH_TIMEOUT_MS
      : defaultTimeoutMs;

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = mergeAbortSignals(init?.signal, timeoutSignal);

    try {
      return await fetch(nextInput, { ...init, signal });
    } catch (error) {
      if (isAbortError(error)) {
        throw new TypeError(`Supabase request timed out after ${timeoutMs}ms`);
      }
      throw error;
    }
  };
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function requestMethod(input: RequestInfo | URL): string | undefined {
  if (typeof input === "string" || input instanceof URL) return undefined;
  return input.method;
}

function replaceRequestUrl(input: RequestInfo | URL, nextUrl: string): RequestInfo | URL {
  if (typeof input === "string") return nextUrl;
  if (input instanceof URL) return new URL(nextUrl);
  if (nextUrl === input.url) return input;
  return new Request(nextUrl, input);
}

function isStorageObjectMutation(
  url: string,
  method: string,
  body: BodyInit | null | undefined,
): boolean {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  if (!/\/storage\/v1\/object\//i.test(url)) return false;
  if (body == null) return true;
  return (
    (typeof Blob !== "undefined" && body instanceof Blob) ||
    (typeof FormData !== "undefined" && body instanceof FormData) ||
    (typeof ArrayBuffer !== "undefined" && body instanceof ArrayBuffer) ||
    ArrayBuffer.isView(body) ||
    (typeof ReadableStream !== "undefined" && body instanceof ReadableStream)
  );
}

function mergeAbortSignals(
  left: AbortSignal | null | undefined,
  right: AbortSignal,
): AbortSignal {
  if (!left) return right;
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function") {
    return AbortSignal.any([left, right]);
  }
  const controller = new AbortController();
  const forward = (signal: AbortSignal) => {
    if (signal.aborted) {
      controller.abort(signal.reason);
      return;
    }
    signal.addEventListener(
      "abort",
      () => {
        controller.abort(signal.reason);
      },
      { once: true },
    );
  };
  forward(left);
  forward(right);
  return controller.signal;
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = "name" in error ? String(error.name) : "";
  return name === "AbortError" || name === "TimeoutError";
}
