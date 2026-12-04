import { en, type I18nKey } from "./en.js";
import { ar } from "./ar.js";
import { de } from "./de.js";
import { es } from "./es.js";
import { fr } from "./fr.js";
import { id } from "./id.js";
import { it } from "./it.js";
import { ko } from "./ko.js";
import { pt } from "./pt.js";
import { ru } from "./ru.js";
import { tr } from "./tr.js";
import { vi } from "./vi.js";
import { zh } from "./zh.js";

interface LocaleDefinition {
  code: string;
  label: string;
  flag: string;
  dateLocale: string;
  dictionary: Record<I18nKey, string>;
}

const LOCALE_DEFINITIONS = [
  {
    code: "en",
    label: "English",
    flag: "🇬🇧",
    dateLocale: "en-US",
    dictionary: en,
  },
  {
    code: "ar",
    label: "العربية",
    flag: "🇸🇦",
    dateLocale: "ar-SA",
    dictionary: ar,
  },
  {
    code: "de",
    label: "Deutsch",
    flag: "🇩🇪",
    dateLocale: "de-DE",
    dictionary: de,
  },
  {
    code: "es",
    label: "Español",
    flag: "🇪🇸",
    dateLocale: "es-ES",
    dictionary: es,
  },
  {
    code: "fr",
    label: "Français",
    flag: "🇫🇷",
    dateLocale: "fr-FR",
    dictionary: fr,
  },
  {
    code: "id",
    label: "Bahasa Indonesia",
    flag: "🇮🇩",
    dateLocale: "id-ID",
    dictionary: id,
  },
  {
    code: "it",
    label: "Italiano",
    flag: "🇮🇹",
    dateLocale: "it-IT",
    dictionary: it,
  },
  {
    code: "ko",
    label: "한국어",
    flag: "🇰🇷",
    dateLocale: "ko-KR",
    dictionary: ko,
  },
  {
    code: "pt",
    label: "Português (Brasil)",
    flag: "🇧🇷",
    dateLocale: "pt-BR",
    dictionary: pt,
  },
  {
    code: "ru",
    label: "Русский",
    flag: "🇷🇺",
    dateLocale: "ru-RU",
    dictionary: ru,
  },
  {
    code: "tr",
    label: "Türkçe",
    flag: "🇹🇷",
    dateLocale: "tr-TR",
    dictionary: tr,
  },
  {
    code: "vi",
    label: "Tiếng Việt",
    flag: "🇻🇳",
    dateLocale: "vi-VN",
    dictionary: vi,
  },
  {
    code: "zh",
    label: "简体中文",
    flag: "🇨🇳",
    dateLocale: "zh-CN",
    dictionary: zh,
  },
] as const satisfies readonly LocaleDefinition[];

export type Locale = (typeof LOCALE_DEFINITIONS)[number]["code"];

export interface LocaleOption {
  code: Locale;
  label: string;
  flag: string;
}

type TranslationParams = Record<string, string | number | boolean | null | undefined>;

const DEFAULT_LOCALE: Locale = "en";

export const SUPPORTED_LOCALES: readonly Locale[] = LOCALE_DEFINITIONS.map(
  (definition) => definition.code,
);

const localeDefinitionByCode = Object.fromEntries(
  LOCALE_DEFINITIONS.map((definition) => [definition.code, definition]),
) as Record<Locale, (typeof LOCALE_DEFINITIONS)[number]>;

let runtimeLocaleOverride: Locale | null = null;

/**
 * The settings store owns the per-account locale, but i18n must not import it:
 * config imports i18n, and settings imports config, so a direct import would cycle.
 * The store registers this lookup once, and every `t()` call follows the account that
 * the auth middleware put in the async context.
 */
type LocaleResolver = () => Locale | null | undefined;
let userLocaleResolver: LocaleResolver | null = null;

export function setUserLocaleResolver(resolver: LocaleResolver | null): void {
  userLocaleResolver = resolver;
}

export function resolveSupportedLocale(locale: string | null | undefined): Locale | null {
  const normalized = locale?.trim().toLowerCase();
  if (!normalized) {
    return null;
  }

  if (Object.hasOwn(localeDefinitionByCode, normalized)) {
    return normalized as Locale;
  }

  const baseLocale = normalized.split("-")[0];
  if (baseLocale && Object.hasOwn(localeDefinitionByCode, baseLocale)) {
    return baseLocale as Locale;
  }

  return null;
}

export function normalizeLocale(
  locale: string | null | undefined,
  fallback: Locale = DEFAULT_LOCALE,
): Locale {
  return resolveSupportedLocale(locale) ?? fallback;
}

export function isSupportedLocale(locale: string): locale is Locale {
  return resolveSupportedLocale(locale) !== null;
}

export function getLocaleOptions(): LocaleOption[] {
  return LOCALE_DEFINITIONS.map(({ code, label, flag }) => ({ code, label, flag }));
}

export function getDateLocale(locale?: Locale): string {
  const activeLocale = locale ?? getLocale();
  return localeDefinitionByCode[activeLocale].dateLocale;
}

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) {
    return template;
  }

  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (fullMatch, key: string) => {
    const value = params[key];
    if (value === undefined || value === null) {
      return fullMatch;
    }

    return String(value);
  });
}

export function getLocale(): Locale {
  if (runtimeLocaleOverride) {
    return runtimeLocaleOverride;
  }

  const localeFromSettings = userLocaleResolver?.();
  if (localeFromSettings) {
    return localeFromSettings;
  }

  const localeFromEnv = process.env.BOT_LOCALE;
  return normalizeLocale(localeFromEnv, DEFAULT_LOCALE);
}

export function setRuntimeLocale(locale: Locale): void {
  runtimeLocaleOverride = locale;
}

export function resetRuntimeLocale(): void {
  runtimeLocaleOverride = null;
}

export function t(key: I18nKey, params?: TranslationParams, locale?: Locale): string {
  const activeLocale = locale ?? getLocale();
  const dictionary = localeDefinitionByCode[activeLocale].dictionary;
  const template = dictionary[key] ?? en[key];

  if (!template) {
    return key;
  }

  return interpolate(template, params);
}
