import type { IncomingPrompt } from "../types/prompt.js";

/**
 * The free tier bills per session, so a session that reaches its daily limit
 * cannot be used again until the reset. Recording the last prompt lets the bot
 * offer to replay it in a forked session, which preserves the conversation and
 * gets a fresh allowance.
 *
 * Kept in memory on purpose: a recovery is only useful while the error message
 * is still on screen. Restarting the bot expires the button instead of reviving
 * a stale prompt that may belong to a session the user has moved on from.
 */
export type RecoverablePromptResponseMode = "text_only" | "text_and_tts";

export interface RecoverablePrompt {
  input: IncomingPrompt;
  responseMode: RecoverablePromptResponseMode;
  userId: number | null;
  createdAt: number;
}

export interface FreeLimitRecovery {
  token: string;
  sessionId: string;
  directory: string;
  chatId: number;
  userId: number | null;
  prompt: RecoverablePrompt | null;
  retryAfterMs: number | null;
  createdAt: number;
}

const PROMPT_TTL_MS = 30 * 60 * 1000;
const RECOVERY_TTL_MS = 30 * 60 * 1000;
const MAX_PROMPTS = 100;
// Attachments travel as data URIs. A recovery only needs the failed prompt for
// a short while, so cap the store rather than let a few large files pin memory.
const MAX_PROMPT_BYTES = 24 * 1024 * 1024;
const MAX_RECOVERIES = 50;

const lastPrompts = new Map<string, RecoverablePrompt>();
let lastPromptBytes = 0;
const freeLimitRecoveries = new Map<string, FreeLimitRecovery>();
const freeLimitHolds = new Map<string, number>();
// A fork inherits the parent's history, so its first request can be large. If
// that immediately exhausts the fresh session too, another fork would just
// repeat the failure. Suppress recovery attempts on a freshly recovered session
// for a short window; after that the user has genuinely used it and may recover
// again.
const recoveredSessions = new Map<string, number>();
const RECOVERY_LOOP_WINDOW_MS = 60 * 1000;
let nextRecoveryToken = 1;

function isExpired(createdAt: number, ttlMs: number, now: number): boolean {
  return now - createdAt > ttlMs;
}

function prune(map: Map<string, { createdAt: number }>, ttlMs: number, max: number): void {
  const now = Date.now();

  for (const [key, value] of map) {
    if (isExpired(value.createdAt, ttlMs, now)) {
      map.delete(key);
    }
  }

  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    map.delete(oldest);
  }
}

function promptSize(prompt: RecoverablePrompt): number {
  let size = prompt.input.text.length;

  for (const part of prompt.input.fileParts) {
    size += (part.url?.length ?? 0) + (part.filename?.length ?? 0) + 64;
  }

  size += prompt.input.photos.length * 64;
  return size;
}

export function rememberLastPrompt(sessionId: string, prompt: RecoverablePrompt): void {
  const previous = lastPrompts.get(sessionId);
  if (previous) {
    lastPromptBytes -= promptSize(previous);
    lastPrompts.delete(sessionId);
  }

  const size = promptSize(prompt);
  if (size > MAX_PROMPT_BYTES) {
    // Too large to be worth replaying; the user can resend the attachment.
    return;
  }

  lastPrompts.set(sessionId, prompt);
  lastPromptBytes += size;
  pruneLastPrompts();
}

function pruneLastPrompts(): void {
  const now = Date.now();

  for (const [key, value] of lastPrompts) {
    if (isExpired(value.createdAt, PROMPT_TTL_MS, now)) {
      lastPrompts.delete(key);
      lastPromptBytes -= promptSize(value);
    }
  }

  while (lastPrompts.size > MAX_PROMPTS || lastPromptBytes > MAX_PROMPT_BYTES) {
    const oldestKey = lastPrompts.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    const oldest = lastPrompts.get(oldestKey);
    lastPrompts.delete(oldestKey);
    if (oldest) {
      lastPromptBytes -= promptSize(oldest);
    }
  }
}

export function getLastPrompt(sessionId: string): RecoverablePrompt | null {
  const prompt = lastPrompts.get(sessionId);
  if (!prompt) {
    return null;
  }

  if (isExpired(prompt.createdAt, PROMPT_TTL_MS, Date.now())) {
    lastPrompts.delete(sessionId);
    lastPromptBytes -= promptSize(prompt);
    return null;
  }

  return prompt;
}

export function clearLastPrompt(sessionId: string): void {
  const prompt = lastPrompts.get(sessionId);
  if (prompt) {
    lastPromptBytes -= promptSize(prompt);
    lastPrompts.delete(sessionId);
  }
}

export interface CreateFreeLimitRecoveryInput {
  sessionId: string;
  directory: string;
  chatId: number;
  userId: number | null;
  retryAfterMs: number | null;
}

export function createFreeLimitRecovery(input: CreateFreeLimitRecoveryInput): FreeLimitRecovery {
  prune(freeLimitRecoveries, RECOVERY_TTL_MS, MAX_RECOVERIES);

  const token = String(nextRecoveryToken++);
  const recovery: FreeLimitRecovery = {
    token,
    sessionId: input.sessionId,
    directory: input.directory,
    chatId: input.chatId,
    userId: input.userId,
    prompt: getLastPrompt(input.sessionId),
    retryAfterMs: input.retryAfterMs,
    createdAt: Date.now(),
  };

  freeLimitRecoveries.set(token, recovery);
  return recovery;
}

export function takeFreeLimitRecovery(token: string): FreeLimitRecovery | null {
  const recovery = freeLimitRecoveries.get(token);
  if (!recovery) {
    return null;
  }

  freeLimitRecoveries.delete(token);

  if (isExpired(recovery.createdAt, RECOVERY_TTL_MS, Date.now())) {
    return null;
  }

  return recovery;
}

/** A new prompt in the same session makes older recovery buttons stale. */
export function clearFreeLimitRecoveriesForSession(sessionId: string): void {
  for (const [token, recovery] of freeLimitRecoveries) {
    if (recovery.sessionId === sessionId) {
      freeLimitRecoveries.delete(token);
    }
  }
}

/**
 * The prompt queue must not drain into a session that just hit the free limit:
 * each queued prompt would fail the same way and be lost. The hold is released
 * when a fresh prompt is attempted or the session is replaced by a recovery.
 */
const FREE_LIMIT_HOLD_MS = 60 * 60 * 1000;

export function holdSessionForFreeLimit(sessionId: string): void {
  freeLimitHolds.set(sessionId, Date.now());
}

export function releaseSessionFreeLimitHold(sessionId: string): void {
  freeLimitHolds.delete(sessionId);
}

export function markSessionAsRecovered(sessionId: string): void {
  recoveredSessions.set(sessionId, Date.now());
}

export function isRecentlyRecoveredSession(sessionId: string): boolean {
  const recoveredAt = recoveredSessions.get(sessionId);
  if (recoveredAt === undefined) {
    return false;
  }

  if (isExpired(recoveredAt, RECOVERY_LOOP_WINDOW_MS, Date.now())) {
    recoveredSessions.delete(sessionId);
    return false;
  }

  return true;
}

export function isSessionFreeLimitHeld(sessionId: string): boolean {
  const heldAt = freeLimitHolds.get(sessionId);
  if (heldAt === undefined) {
    return false;
  }

  if (isExpired(heldAt, FREE_LIMIT_HOLD_MS, Date.now())) {
    freeLimitHolds.delete(sessionId);
    return false;
  }

  return true;
}

/** Test hook: module maps are process-wide, like the real prompt queue. */
export function __resetPromptRecoveryForTests(): void {
  lastPrompts.clear();
  lastPromptBytes = 0;
  freeLimitRecoveries.clear();
  freeLimitHolds.clear();
  recoveredSessions.clear();
  nextRecoveryToken = 1;
}
