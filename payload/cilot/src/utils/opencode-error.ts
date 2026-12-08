import { isRecord } from "./type-guards.js";

const SERVER_UNAVAILABLE_ERROR_MARKERS = [
  "fetch failed",
  "econnrefused",
  "connection refused",
  "connect refused",
];

export function isExpectedOpencodeUnavailableError(error: unknown): boolean {
  if (!error) {
    return false;
  }

  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.toLowerCase();

  return (
    normalized.includes("fetch failed") ||
    normalized.includes("failed to fetch") ||
    normalized.includes("econnrefused") ||
    normalized.includes("econnreset") ||
    normalized.includes("enotfound") ||
    normalized.includes("connectex")
  );
}

function hasServerUnavailableMarker(value: string): boolean {
  const lower = value.toLowerCase();
  return SERVER_UNAVAILABLE_ERROR_MARKERS.some((marker) => lower.includes(marker));
}

/**
 * Walks the error `cause` chain looking for a "server unavailable" marker
 * (fetch failures, connection refused, ...). Mirrors the previous per-service
 * implementations in session-cache-service and model-selection-service.
 */
export function isServerUnavailableError(error: unknown): boolean {
  const queue: unknown[] = [error];
  const seen = new Set<unknown>();

  while (queue.length > 0) {
    const current = queue.pop();

    if (!current || seen.has(current)) {
      continue;
    }

    seen.add(current);

    if (typeof current === "string") {
      if (hasServerUnavailableMarker(current)) {
        return true;
      }

      continue;
    }

    if (current instanceof Error) {
      if (hasServerUnavailableMarker(`${current.name}: ${current.message}`)) {
        return true;
      }

      if (current.cause) {
        queue.push(current.cause);
      }

      continue;
    }

    if (isRecord(current)) {
      if (typeof current.code === "string" && hasServerUnavailableMarker(current.code)) {
        return true;
      }

      if (typeof current.message === "string" && hasServerUnavailableMarker(current.message)) {
        return true;
      }

      if (current.cause) {
        queue.push(current.cause);
      }
    }
  }

  return false;
}

/**
 * Extracts a human-readable message from an unknown error value:
 * Error instance -> message, string -> itself, object -> data.message / message / name.
 * Whitespace-only values fall through to the next candidate; returns null when
 * nothing usable is found.
 */
export function extractErrorMessage(error: unknown): string | null {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }

  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }

  if (!isRecord(error)) {
    return null;
  }

  const data = error.data;
  if (isRecord(data)) {
    const message = data.message;
    if (typeof message === "string" && message.trim()) {
      return message.trim();
    }
  }

  if (typeof error.message === "string" && error.message.trim()) {
    return error.message.trim();
  }

  if (typeof error.name === "string" && error.name.trim()) {
    return error.name.trim();
  }

  return null;
}

const FREE_LIMIT_MARKERS = ["freeusagelimiterror", "free usage limit reached"];

/**
 * Whether a session error is the provider's free-tier exhaustion rather than a
 * transient failure. The SDK keeps the provider response body as a string, so
 * the message marker is checked as well as the normalized error type.
 */
export function isFreeLimitError(error: unknown): boolean {
  const queue: unknown[] = [error];
  const seen = new Set<unknown>();

  while (queue.length > 0) {
    const current = queue.pop();
    if (!current || seen.has(current)) {
      continue;
    }
    seen.add(current);

    if (typeof current === "string") {
      const lower = current.toLowerCase();
      if (FREE_LIMIT_MARKERS.some((marker) => lower.includes(marker))) {
        return true;
      }
      continue;
    }

    if (!isRecord(current)) {
      continue;
    }

    if (current.type === "provider.free-limit" || current.name === "provider.free-limit") {
      return true;
    }

    for (const key of ["message", "body", "data", "response", "error", "cause"] as const) {
      if (current[key] !== undefined) {
        queue.push(current[key]);
      }
    }
  }

  return false;
}

/**
 * The provider sends `retryAfterMs` next to the free-limit error. It is used only
 * to tell the user when the limit resets; recovery itself does not depend on it.
 */
export function getFreeLimitRetryAfterMs(error: unknown): number | null {
  if (!isRecord(error)) {
    return null;
  }

  const value = error.retryAfterMs;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value;
  }

  const data = error.data;
  if (isRecord(data)) {
    const nested = data.retryAfterMs;
    if (typeof nested === "number" && Number.isFinite(nested) && nested > 0) {
      return nested;
    }
  }

  return null;
}
