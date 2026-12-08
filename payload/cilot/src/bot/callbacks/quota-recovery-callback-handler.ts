import type { Context } from "grammy";
import type { Session } from "@opencode-ai/sdk/v2";
import { t } from "../../i18n/index.js";
import { logger } from "../../utils/logger.js";
import { opencodeClient } from "../../opencode/client.js";
import {
  markSessionAsRecovered,
  takeFreeLimitRecovery,
} from "../../app/managers/prompt-recovery-manager.js";
import { loadUserMessages } from "../../app/services/message-history-service.js";
import { recordSessionOwnership } from "../../app/services/session-access.js";
import { applySessionSettings } from "../../app/services/session-settings-service.js";
import { ingestSessionInfoForCache } from "../../app/services/session-cache-service.js";
import { attachToSession } from "../../app/services/attach-service.js";
import { getStoredAgent } from "../../app/services/agent-selection-service.js";
import { getStoredModel } from "../../app/services/model-selection-service.js";
import { getCurrentProject, setCurrentSession as setSettingsSession } from "../../app/stores/settings-store.js";
import type { SessionInfo } from "../../app/types/session.js";
import { can, isAdminUser } from "../../app/services/access-control.js";
import { processUserPrompt, type ProcessPromptDeps } from "../handlers/prompt.js";

const QUOTA_RECOVERY_PREFIX = "quota:continue:";

function callbackUserId(ctx: Context): number | undefined {
  return ctx.from?.id;
}

async function editRecoveryMessage(ctx: Context, text: string): Promise<void> {
  await ctx.editMessageText(text).catch((error) => {
    logger.debug("[QuotaRecovery] Could not edit the recovery message:", error);
  });
}

/**
 * Continues an exhausted free-tier session in a fork.
 *
 * The fork is taken *before* the last user message, so the failed prompt is not
 * duplicated and the prior conversation is preserved. The fork has its own
 * prompt-cache key, which means the provider treats it as a fresh session with
 * a fresh daily allowance.
 */
export async function handleQuotaRecoveryCallback(
  ctx: Context,
  deps: ProcessPromptDeps,
): Promise<boolean> {
  const data = ctx.callbackQuery?.data;
  if (!data?.startsWith(QUOTA_RECOVERY_PREFIX)) {
    return false;
  }

  const token = data.slice(QUOTA_RECOVERY_PREFIX.length);
  const recovery = takeFreeLimitRecovery(token);
  const userId = callbackUserId(ctx);

  if (!recovery) {
    await ctx
      .answerCallbackQuery({ text: t("interaction.blocked.expired"), show_alert: true })
      .catch(() => {});
    return true;
  }

  const chatId = ctx.chat?.id;
  if (!chatId || chatId !== recovery.chatId) {
    await ctx
      .answerCallbackQuery({ text: t("callback.processing_error"), show_alert: true })
      .catch(() => {});
    return true;
  }

  if (recovery.userId && userId !== recovery.userId) {
    // An admin can continue another account's session only when cross-user access
    // is switched on; the same rule that guards opening a session by id.
    const adminOverride = isAdminUser(userId) && can(userId, "cross_user_sessions");
    if (!adminOverride) {
      await ctx
        .answerCallbackQuery({ text: t("callback.processing_error"), show_alert: true })
        .catch(() => {});
      return true;
    }
  }

  await ctx.answerCallbackQuery().catch(() => {});

  if (!recovery.prompt) {
    await editRecoveryMessage(ctx, t("bot.free_limit_recovery_failed"));
    return true;
  }

  const currentProject = getCurrentProject();
  if (!currentProject || currentProject.worktree !== recovery.directory) {
    logger.warn(
      `[QuotaRecovery] Project changed after the free-limit error. expected=${recovery.directory} current=${currentProject?.worktree ?? "none"}`,
    );
    await editRecoveryMessage(ctx, t("bot.free_limit_recovery_failed"));
    return true;
  }

  try {
    const userMessages = await loadUserMessages(recovery.sessionId, recovery.directory).catch(
      (error) => {
        logger.warn("[QuotaRecovery] Could not load the parent session messages:", error);
        return [];
      },
    );
    const lastUserMessage = userMessages[0];

    let rawSession: Session | undefined;
    let sessionInfo: SessionInfo | null = null;

    if (lastUserMessage) {
      const { data: forkedSession, error: forkError } = await opencodeClient.session.fork({
        sessionID: recovery.sessionId,
        messageID: lastUserMessage.id,
      });

      if (forkError || !forkedSession) {
        logger.warn(
          `[QuotaRecovery] Fork failed for session=${recovery.sessionId}; creating a fresh session:`,
          forkError,
        );
      } else {
        rawSession = forkedSession;
        sessionInfo = {
          id: forkedSession.id,
          title: forkedSession.title,
          directory: recovery.directory,
        };
        // The fork carries the model and agent of the exhausted session.
        applySessionSettings(forkedSession);
      }
    }

    if (!sessionInfo) {
      const { data: createdSession, error: createError } = await opencodeClient.session.create({
        directory: recovery.directory,
      });

      if (createError || !createdSession) {
        logger.error("[QuotaRecovery] Could not create a replacement session:", createError);
        await editRecoveryMessage(ctx, t("bot.free_limit_recovery_failed"));
        return true;
      }

      rawSession = createdSession;
      sessionInfo = {
        id: createdSession.id,
        title: createdSession.title,
        directory: recovery.directory,
      };
    }

    if (rawSession) {
      await ingestSessionInfoForCache(rawSession);
    }

    // setCurrentSession from the settings store is used directly: the service
    // wrapper clears the prompt queue on a session switch, but a recovery is a
    // continuation and the prompts queued behind the failed turn must survive.
    recordSessionOwnership(userId, sessionInfo.id);
    markSessionAsRecovered(sessionInfo.id);
    setSettingsSession(sessionInfo);
    deps.resetInteractions("free_limit_recovery");

    await attachToSession({
      ...deps,
      chatId,
      session: sessionInfo,
    });

    deps.keyboardManager.updateAgent(getStoredAgent());
    deps.keyboardManager.updateModel(getStoredModel());

    await editRecoveryMessage(ctx, t("bot.free_limit_recovery_started", { title: sessionInfo.title }));

    logger.info(
      `[QuotaRecovery] Continuing session=${recovery.sessionId} in session=${sessionInfo.id} token=${token}`,
    );

    const dispatched = await processUserPrompt(ctx, recovery.prompt.input, deps, {
      responseMode: recovery.prompt.responseMode,
    });

    if (!dispatched) {
      await ctx.reply(t("bot.free_limit_recovery_failed")).catch(() => {});
    }
  } catch (error) {
    logger.error("[QuotaRecovery] Failed to continue the session:", error);
    await editRecoveryMessage(ctx, t("bot.free_limit_recovery_failed"));
  }

  return true;
}
