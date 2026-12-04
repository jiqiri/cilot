import { InlineKeyboard } from "grammy";
import {
  getCompactOutputMode,
  getDeleteCompactProgressOnFinish,
  getPromptQueueEnabled,
  getResponseStreamingMode,
  getSendDiffFileAttachments,
  getPinnedDashboardEnabled,
  getShowAssistantRunFooter,
  getShowThinkingContent,
  getShowToolDetails,
  getTtsMode,
  type ResponseStreamingMode,
  type TtsMode,
} from "../../app/stores/settings-store.js";
import { getLocale, getLocaleOptions, t } from "../../i18n/index.js";

export const SETTINGS_CALLBACK_PREFIX = "settings:";
export const SETTINGS_PERSONA_CALLBACK = `${SETTINGS_CALLBACK_PREFIX}persona`;
export const SETTINGS_LANGUAGE_CALLBACK = `${SETTINGS_CALLBACK_PREFIX}language`;
export const SETTINGS_LANGUAGE_BACK_CALLBACK = `${SETTINGS_CALLBACK_PREFIX}language_back`;
export const SETTINGS_LANGUAGE_SELECT_PREFIX = `${SETTINGS_CALLBACK_PREFIX}language:`;
export const SETTINGS_COMPACT_OUTPUT_CALLBACK = `${SETTINGS_CALLBACK_PREFIX}compact_output`;
export const SETTINGS_DELETE_PROGRESS_ON_FINISH_CALLBACK = `${SETTINGS_CALLBACK_PREFIX}delete_progress_on_finish`;
export const SETTINGS_TOOL_DETAILS_CALLBACK = `${SETTINGS_CALLBACK_PREFIX}tool_details`;
export const SETTINGS_THINKING_CONTENT_CALLBACK = `${SETTINGS_CALLBACK_PREFIX}thinking_content`;
export const SETTINGS_RESPONSE_STREAMING_CALLBACK = `${SETTINGS_CALLBACK_PREFIX}response_streaming`;
export const SETTINGS_DIFF_FILES_CALLBACK = `${SETTINGS_CALLBACK_PREFIX}diff_files`;
export const SETTINGS_ASSISTANT_FOOTER_CALLBACK = `${SETTINGS_CALLBACK_PREFIX}assistant_footer`;
export const SETTINGS_PIN_SESSION_DASHBOARD_CALLBACK = `${SETTINGS_CALLBACK_PREFIX}pin_session_dashboard`;
export const SETTINGS_TTS_CALLBACK = `${SETTINGS_CALLBACK_PREFIX}tts`;
export const SETTINGS_PROMPT_QUEUE_CALLBACK = `${SETTINGS_CALLBACK_PREFIX}prompt_queue`;

export function formatBooleanSettingValue(enabled: boolean): string {
  return enabled ? t("settings.value.on") : t("settings.value.off");
}

export function formatTtsModeValue(mode: TtsMode): string {
  if (mode === "all") {
    return t("status.tts.all");
  }

  if (mode === "auto") {
    return t("status.tts.auto");
  }

  return t("status.tts.off");
}

export function formatResponseStreamingModeValue(mode: ResponseStreamingMode): string {
  return mode === "draft"
    ? t("settings.response_streaming.draft")
    : t("settings.response_streaming.edit");
}

export function formatLocaleSettingValue(): string {
  const currentLocale = getLocale();
  const option = getLocaleOptions().find((entry) => entry.code === currentLocale);
  return option ? `${option.flag} ${option.label}` : currentLocale;
}

export function buildLanguageMenuView(): { text: string; keyboard: InlineKeyboard } {
  const currentLocale = getLocale();
  const options = getLocaleOptions();
  const keyboard = new InlineKeyboard();

  options.forEach((option, index) => {
    const marker = option.code === currentLocale ? "✅ " : "";
    keyboard.text(
      `${marker}${option.flag} ${option.label}`,
      `${SETTINGS_LANGUAGE_SELECT_PREFIX}${option.code}`,
    );
    if (index % 2 === 1) {
      keyboard.row();
    }
  });

  if (options.length % 2 === 1) {
    keyboard.row();
  }

  keyboard.text(t("settings.language.back"), SETTINGS_LANGUAGE_BACK_CALLBACK);
  return { text: t("settings.language.title"), keyboard };
}

export function buildSettingsMenuView(): { text: string; keyboard: InlineKeyboard } {
  const compactOutputMode = getCompactOutputMode();
  const deleteCompactProgressOnFinish = getDeleteCompactProgressOnFinish();
  const showToolDetails = getShowToolDetails();
  const showThinkingContent = getShowThinkingContent();
  const responseStreamingMode = getResponseStreamingMode();
  const sendDiffFileAttachments = getSendDiffFileAttachments();
  const showAssistantRunFooter = getShowAssistantRunFooter();
  const pinnedDashboardEnabled = getPinnedDashboardEnabled();
  const ttsMode = getTtsMode();
  const promptQueueEnabled = getPromptQueueEnabled();
  const keyboard = new InlineKeyboard()
    .text(
      `${t("settings.language.label")}: ${formatLocaleSettingValue()}`,
      SETTINGS_LANGUAGE_CALLBACK,
    )
    .row()
    .text(
      `${t("settings.compact_output.label")}: ${formatBooleanSettingValue(compactOutputMode)}`,
      SETTINGS_COMPACT_OUTPUT_CALLBACK,
    );

  if (compactOutputMode) {
    keyboard.row().text(
      `${t("settings.delete_progress_on_finish.label")}: ${formatBooleanSettingValue(deleteCompactProgressOnFinish)}`,
      SETTINGS_DELETE_PROGRESS_ON_FINISH_CALLBACK,
    );
  } else {
    keyboard.row().text(
      `${t("settings.thinking_content.label")}: ${formatBooleanSettingValue(showThinkingContent)}`,
      SETTINGS_THINKING_CONTENT_CALLBACK,
    );

    keyboard.row().text(
      `${t("settings.diff_files.label")}: ${formatBooleanSettingValue(sendDiffFileAttachments)}`,
      SETTINGS_DIFF_FILES_CALLBACK,
    );
  }

  keyboard
    .row()
    .text(
      `${t("settings.tool_details.label")}: ${formatBooleanSettingValue(showToolDetails)}`,
      SETTINGS_TOOL_DETAILS_CALLBACK,
    )
    .row()
    .text(
      `${t("settings.response_streaming.label")}: ${formatResponseStreamingModeValue(responseStreamingMode)}`,
      SETTINGS_RESPONSE_STREAMING_CALLBACK,
    )
    .row()
    .text(
      `${t("settings.assistant_footer.label")}: ${formatBooleanSettingValue(showAssistantRunFooter)}`,
      SETTINGS_ASSISTANT_FOOTER_CALLBACK,
    )
    .row()
    .text(
      `${t("settings.pin_session_dashboard.label")}: ${formatBooleanSettingValue(pinnedDashboardEnabled)}`,
      SETTINGS_PIN_SESSION_DASHBOARD_CALLBACK,
    )
    .row()
    .text(`${t("settings.tts.label")}: ${formatTtsModeValue(ttsMode)}`, SETTINGS_TTS_CALLBACK)
    .row()
    .text(
      `${t("settings.prompt_queue.label")}: ${formatBooleanSettingValue(promptQueueEnabled)}`,
      SETTINGS_PROMPT_QUEUE_CALLBACK,
    );

  keyboard.row().text(t("persona.settings_entry"), SETTINGS_PERSONA_CALLBACK);

  return {
    text: t("settings.menu.title"),
    keyboard,
  };
}
