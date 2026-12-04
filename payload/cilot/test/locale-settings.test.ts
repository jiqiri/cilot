import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const FIRST_USER = 111_111_111;
const SECOND_USER = 222_222_222;

let getLocaleOptions: typeof import("../src/i18n/index.js").getLocaleOptions;
let t: typeof import("../src/i18n/index.js").t;
let withSettingsUser: typeof import("../src/app/stores/settings-store.js").withSettingsUser;
let setUserLocale: typeof import("../src/app/stores/settings-store.js").setUserLocale;
let flushSettings: typeof import("../src/app/stores/settings-store.js").flushSettings;
let buildSettingsMenuView: typeof import("../src/bot/menus/settings-menu.js").buildSettingsMenuView;
let buildLanguageMenuView: typeof import("../src/bot/menus/settings-menu.js").buildLanguageMenuView;
let tempHome: string;

beforeAll(async () => {
  tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "cilot-locale-test-"));
  process.env.CILOT_HOME = tempHome;
  process.env.TELEGRAM_BOT_TOKEN = "test:token";
  process.env.TELEGRAM_ALLOWED_USER_ID = String(FIRST_USER);
  process.env.OPENCODE_MODEL_PROVIDER = "opencode";
  process.env.OPENCODE_MODEL_ID = "test-model";
  process.env.BOT_LOCALE = "en";

  ({ getLocaleOptions, t } = await import("../src/i18n/index.js"));
  ({ withSettingsUser, setUserLocale, flushSettings } = await import(
    "../src/app/stores/settings-store.js"
  ));
  ({ buildSettingsMenuView, buildLanguageMenuView } = await import(
    "../src/bot/menus/settings-menu.js"
  ));
});

afterAll(async () => {
  await flushSettings();
  await fs.rm(tempHome, { recursive: true, force: true });
});

describe("per-account UI language", () => {
  it("gives every supported locale a flag", () => {
    const options = getLocaleOptions();

    expect(options.length).toBeGreaterThan(1);
    for (const option of options) {
      expect(option.flag).toMatch(/^\p{Regional_Indicator}{2}$/u);
    }
    expect(options.find((option) => option.code === "vi")?.flag).toBe("🇻🇳");
  });

  it("translates the UI with the active account's locale", () => {
    withSettingsUser(FIRST_USER, () => {
      setUserLocale("vi");
      expect(t("settings.value.on")).toBe("Bật");
    });

    withSettingsUser(SECOND_USER, () => {
      setUserLocale("en");
      expect(t("settings.value.on")).toBe("On");
    });

    withSettingsUser(FIRST_USER, () => {
      expect(t("settings.value.on")).toBe("Bật");
    });
  });

  it("falls back to BOT_LOCALE when an account has no language yet", () => {
    withSettingsUser(333_333_333, () => {
      expect(t("settings.value.on")).toBe("On");
    });
  });

  it("builds a flag picker and marks the current language", () => {
    withSettingsUser(FIRST_USER, () => {
      setUserLocale("vi");
      const view = buildLanguageMenuView();
      const labels = view.keyboard.inline_keyboard.flat().map((button) => button.text);

      expect(view.text).toBe("🌐 Chọn ngôn ngữ");
      expect(labels).toContain("✅ 🇻🇳 Tiếng Việt");
      expect(labels).toContain("🇬🇧 English");
      expect(labels).toContain("🇰🇷 한국어");
    });
  });

  it("shows the current language in the settings menu", () => {
    withSettingsUser(FIRST_USER, () => {
      setUserLocale("vi");
      const labels = buildSettingsMenuView().keyboard.inline_keyboard
        .flat()
        .map((button) => button.text);

      expect(labels).toContain("Ngôn ngữ: 🇻🇳 Tiếng Việt");
    });
  });
});
