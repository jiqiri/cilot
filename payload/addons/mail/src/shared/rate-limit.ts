/**
 * In-process per-account budget.
 *
 * One connection per call is deliberate, so the thing worth limiting is calls, not
 * connections. 30/minute is far above a scheduled task every 15 minutes and far below a
 * runaway loop, and the counter is per process, which is per workspace, which is per account.
 */

const WINDOW_MS = 60_000;
const MAX_CALLS = 30;

const SEND_WINDOW_MS = 60 * 60_000;

const calls = new Map<string, number[]>();
const sendCalls = new Map<string, number[]>();

export function takeBudget(account: string, now = Date.now()): boolean {
  const recent = (calls.get(account) ?? []).filter((stamp) => now - stamp < WINDOW_MS);
  if (recent.length >= MAX_CALLS) {
    calls.set(account, recent);
    return false;
  }
  recent.push(now);
  calls.set(account, recent);
  return true;
}

/**
 * A separate hourly budget for mail_send. Reading a mailbox is cheap; sending is not, and a
 * prompt-injected loop must not be able to turn a single grant into a mail relay. The limit
 * is per account and is deliberately independent of the read budget.
 */
export function takeSendBudget(account: string, hourlyLimit: number, now = Date.now()): boolean {
  const limit = Number.isFinite(hourlyLimit)
    ? Math.max(1, Math.min(100, Math.floor(hourlyLimit)))
    : 10;
  const recent = (sendCalls.get(account) ?? []).filter((stamp) => now - stamp < SEND_WINDOW_MS);
  if (recent.length >= limit) {
    sendCalls.set(account, recent);
    return false;
  }
  recent.push(now);
  sendCalls.set(account, recent);
  return true;
}
