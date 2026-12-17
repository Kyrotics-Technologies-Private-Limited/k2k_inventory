import type { AxiosRequestConfig } from "axios";
import api from "./api";

interface CacheEntry {
  expiresAt: number;
  data: unknown;
}

const inFlight = new Map<string, Promise<unknown>>();
const refCache = new Map<string, CacheEntry>();

function abortError(): DOMException {
  return new DOMException("Request aborted", "AbortError");
}

function withSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

/**
 * Coalesces concurrent identical GET requests and supports explicit short-TTL
 * caching strictly for low-churn reference catalogs (ttlMs = 0 by default).
 */
export async function cachedGet<T>(
  key: string,
  url: string,
  options?: {
    config?: AxiosRequestConfig;
    ttlMs?: number;
    signal?: AbortSignal;
  }
): Promise<T> {
  const ttlMs = options?.ttlMs ?? 0;
  const signal = options?.signal;

  if (signal?.aborted) {
    throw abortError();
  }

  if (ttlMs > 0) {
    const cached = refCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data as T;
    }
    if (cached) refCache.delete(key);
  }

  let pending = inFlight.get(key) as Promise<T> | undefined;
  if (!pending) {
    // Shared request omits caller-specific AbortSignal so one component unmount
    // does not abort another subscriber waiting on the same key.
    const reqConfig = options?.config ? { ...options.config, signal: undefined } : undefined;
    pending = api
      .get<T>(url, reqConfig)
      .then((res) => {
        if (ttlMs > 0 && inFlight.get(key) === pending) {
          refCache.set(key, {
            data: res.data,
            expiresAt: Date.now() + ttlMs,
          });
        }
        return res.data;
      })
      .finally(() => {
        if (inFlight.get(key) === pending) inFlight.delete(key);
      });
    inFlight.set(key, pending);
  }

  return withSignal(pending, signal);
}

export function invalidateRequestCache(prefix?: string): void {
  if (!prefix) {
    refCache.clear();
    inFlight.clear();
    return;
  }
  for (const key of refCache.keys()) {
    if (key.startsWith(prefix)) {
      refCache.delete(key);
    }
  }
  for (const key of inFlight.keys()) {
    if (key.startsWith(prefix)) inFlight.delete(key);
  }
}
