import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The free tier rejects a session after it has used its daily allowance.
 * These tests pin the error detection that turns that provider response into
 * the "continue in a new session" offer instead of a bare error.
 */
import {
  getFreeLimitRetryAfterMs,
  isFreeLimitError,
} from "../src/utils/opencode-error.js";
import {
  clearFreeLimitRecoveriesForSession,
  createFreeLimitRecovery,
  getLastPrompt,
  holdSessionForFreeLimit,
  isRecentlyRecoveredSession,
  isSessionFreeLimitHeld,
  markSessionAsRecovered,
  releaseSessionFreeLimitHold,
  rememberLastPrompt,
  takeFreeLimitRecovery,
  __resetPromptRecoveryForTests,
} from "../src/app/managers/prompt-recovery-manager.js";
import { V2EventNormalizer } from "../src/opencode/v2/event-normalizer.js";

const FREE_LIMIT_ERROR = {
  type: "provider.free-limit",
  message: "Free usage limit reached. Please try again later.",
  status: 429,
  response: {
    body: JSON.stringify({
      type: "error",
      error: {
        type: "FreeUsageLimitError",
        message: "Free usage limit reached. Please try again later.",
      },
    }),
  },
  retryAfterMs: 63_321_000,
};

beforeEach(() => {
  __resetPromptRecoveryForTests();
  vi.useRealTimers();
});

describe("free-limit error detection", () => {
  it("recognises the normalised provider error", () => {
    expect(isFreeLimitError(FREE_LIMIT_ERROR)).toBe(true);
  });

  it("recognises a raw FreeUsageLimitError body without the type marker", () => {
    expect(
      isFreeLimitError({
        status: 429,
        response: { body: '{"error":{"type":"FreeUsageLimitError"}}' },
      }),
    ).toBe(true);
  });

  it("does not treat unrelated 429s as a free-limit error", () => {
    expect(
      isFreeLimitError({
        status: 429,
        message: "Too many requests",
        response: { body: '{"error":{"type":"RateLimitError"}}' },
      }),
    ).toBe(false);
  });

  it("recognises the normalized V2 error and keeps the reset delay", () => {
    const normalized = {
      name: "provider.free-limit",
      data: { message: "Free usage limit reached.", retryAfterMs: 63_321_000 },
    };
    expect(isFreeLimitError(normalized)).toBe(true);
    expect(getFreeLimitRetryAfterMs(normalized)).toBe(63_321_000);
  });

  it("preserves the reset delay when normalizing an execution failure", () => {
    const normalizer = new V2EventNormalizer("/work/project");
    const events = normalizer.normalize({
      type: "session.execution.failed",
      location: { directory: "/work/project" },
      data: {
        sessionID: "ses_test",
        error: {
          type: "provider.free-limit",
          message: "Free usage limit reached.",
          retryAfterMs: 63_321_000,
        },
      },
    });

    const errorEvent = events.find((event) => event.type === "session.error");
    expect(errorEvent?.properties).toEqual({
      sessionID: "ses_test",
      error: {
        name: "provider.free-limit",
        data: { message: "Free usage limit reached.", retryAfterMs: 63_321_000 },
      },
    });
  });

  it("reads the retry delay from the error or its data", () => {
    expect(getFreeLimitRetryAfterMs(FREE_LIMIT_ERROR)).toBe(63_321_000);
    expect(getFreeLimitRetryAfterMs({ data: { retryAfterMs: 1_000 } })).toBe(1_000);
    expect(getFreeLimitRetryAfterMs({ retryAfterMs: 0 })).toBeNull();
    expect(getFreeLimitRetryAfterMs(null)).toBeNull();
  });
});

describe("free-limit recovery store", () => {
  const prompt = {
    input: { text: "fix the bug", fileParts: [], photos: [] },
    responseMode: "text_only" as const,
    userId: 123,
    createdAt: Date.now(),
  };

  it("keeps the last prompt per session and drops it after a recovery is taken", () => {
    rememberLastPrompt("ses_1", prompt);
    expect(getLastPrompt("ses_1")).toEqual(prompt);

    const recovery = createFreeLimitRecovery({
      sessionId: "ses_1",
      directory: "/work",
      chatId: 42,
      userId: 123,
      retryAfterMs: 1_000,
    });

    expect(recovery.prompt).toEqual(prompt);
    expect(takeFreeLimitRecovery(recovery.token)).toEqual(recovery);
    expect(takeFreeLimitRecovery(recovery.token)).toBeNull();
  });

  it("ignores expired prompts", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    rememberLastPrompt("ses_1", { ...prompt, createdAt: Date.now() });

    vi.setSystemTime(new Date("2026-01-01T02:00:00Z"));
    expect(getLastPrompt("ses_1")).toBeNull();
  });

  it("clears recoveries when a newer prompt is sent in the same session", () => {
    rememberLastPrompt("ses_1", prompt);
    const first = createFreeLimitRecovery({
      sessionId: "ses_1",
      directory: "/work",
      chatId: 42,
      userId: 123,
      retryAfterMs: null,
    });

    clearFreeLimitRecoveriesForSession("ses_1");
    expect(takeFreeLimitRecovery(first.token)).toBeNull();
  });

  it("suppresses another recovery on a session that was just recovered", () => {
    markSessionAsRecovered("ses_fork");
    expect(isRecentlyRecoveredSession("ses_fork")).toBe(true);

    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    markSessionAsRecovered("ses_fork");

    vi.setSystemTime(new Date("2026-01-01T00:01:01Z"));
    expect(isRecentlyRecoveredSession("ses_fork")).toBe(false);
  });

  it("holds the session so the queue does not drain into it", () => {
    holdSessionForFreeLimit("ses_1");
    expect(isSessionFreeLimitHeld("ses_1")).toBe(true);

    releaseSessionFreeLimitHold("ses_1");
    expect(isSessionFreeLimitHeld("ses_1")).toBe(false);
  });
});
