import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { InstalledAddon } from "../src/app/services/addon-manifest-service.js";

let tempHome: string;
let parseFieldInput: typeof import("../src/app/services/addon-config-service.js").parseFieldInput;
let writeProfile: typeof import("../src/app/services/addon-config-service.js").writeProfile;
let menu: typeof import("../src/bot/menus/addon-menu.js");
let t: typeof import("../src/i18n/index.js").t;

beforeAll(async () => {
  tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "cilot-addon-ui-"));
  process.env.TELEGRAM_BOT_TOKEN = "test:token";
  process.env.TELEGRAM_ALLOWED_USER_ID = "630868685";
  process.env.OPENCODE_MODEL_PROVIDER = "opencode";
  process.env.OPENCODE_MODEL_ID = "test-model";
  process.env.BOT_LOCALE = "en";

  ({ parseFieldInput, writeProfile } = await import(
    "../src/app/services/addon-config-service.js"
  ));
  menu = await import("../src/bot/menus/addon-menu.js");
  ({ t } = await import("../src/i18n/index.js"));
});

afterAll(async () => {
  await fs.rm(tempHome, { recursive: true, force: true });
});

const addon: InstalledAddon = {
  id: "mail",
  root: "/tmp/addon-mail",
  configRoot: "/tmp/addon-mail-config",
  stateRoot: "/tmp/addon-mail-state",
  manifest: {
    id: "mail",
    name: "Mail",
    version: "1.2.0",
    entry: "dist/server.js",
    scope: "per-user",
    tools: [{ name: "send", readOnly: false }],
    config: {
      allowSend: { type: "boolean", default: false, label: "Allow sending mail" },
      smtpSecurity: {
        type: "enum",
        values: ["starttls", "tls"],
        default: "starttls",
        label: "SMTP connection type",
      },
      smtpAuth: {
        type: "enum",
        values: ["auto", "plain", "login", "cram-md5"],
        default: "auto",
        label: "SMTP authentication type",
      },
    },
  },
};

describe("mail add-on sending UI", () => {
  it("accepts boolean and enum button values and rejects invalid ones", () => {
    expect(parseFieldInput({ type: "boolean" }, "true")).toBe(true);
    expect(parseFieldInput({ type: "boolean" }, "false")).toBe(false);
    expect(parseFieldInput({ type: "enum", values: ["starttls", "tls"] }, "tls")).toBe("tls");
    expect(() => parseFieldInput({ type: "boolean" }, "yes")).toThrow();
    expect(() => parseFieldInput({ type: "enum", values: ["starttls", "tls"] }, "plain")).toThrow();
  });

  it("asks for confirmation with a resolved account id and no unresolved placeholders", () => {
    const text = menu.buildSendConfirmText(630868685);
    expect(text).toContain("630868685");
    expect(text).not.toMatch(/\{[^}]+\}/);
  });

  it("shows the sending warning only when sending is enabled", () => {
    const base = {
      addon,
      enabled: true,
      granted: 1,
      total: 1,
      policyDefault: "admin-only",
      profileSummary: "Allow sending mail: Yes",
      credentialsSet: true,
      isAdmin: true,
    };
    expect(menu.buildDetailText({ ...base, sendingEnabled: true })).toContain(
      t("addons.profile.send_enabled"),
    );
    expect(menu.buildDetailText({ ...base, sendingEnabled: false })).not.toContain(
      t("addons.profile.send_enabled"),
    );
  });

  it("labels profile booleans and SMTP enums instead of showing raw values", () => {
    const { profile, field } = { profile: { allowSend: false }, field: addon.manifest!.config!.allowSend! };
    expect(menu.buildFieldText(field, "allowSend", profile)).toContain("No");
    expect(menu.summarizeProfileForDisplay(addon, { allowSend: true, smtpSecurity: "tls", smtpAuth: "auto" }, ["allowSend", "smtpSecurity", "smtpAuth"])).toContain("TLS/SSL");
    expect(menu.summarizeProfileForDisplay(addon, { smtpAuth: "auto" }, ["smtpAuth"])).toContain(t("addons.smtp.auto"));
    expect(menu.summarizeProfileForDisplay(addon, { smtpAuth: "auto" }, ["smtpAuth"])).not.toMatch(/\{[^}]+\}/);
  });

  it("allows saving mail settings in labels mode when folders provide the read scope", async () => {
    const configRoot = await fs.mkdtemp(path.join(tempHome, "profile-"));
    const mailAddon: InstalledAddon = {
      ...addon,
      root: path.join(configRoot, "root"),
      configRoot,
      stateRoot: path.join(configRoot, "state"),
    };
    await fs.mkdir(path.join(configRoot, "users", "630868685"), { recursive: true });
    const saved = await writeProfile(mailAddon, 630868685, {
      mode: "labels",
      labels: [],
      folders: ["INBOX"],
      allowSend: false,
    });
    expect(saved.allowSend).toBe(false);
    const enabled = await writeProfile(mailAddon, 630868685, {
      ...saved,
      allowSend: true,
    });
    expect(enabled.allowSend).toBe(true);

    await expect(
      writeProfile(mailAddon, 630868685, {
        mode: "labels",
        labels: [],
        folders: [],
        allowSend: false,
      }),
    ).rejects.toThrow(/labels mode needs at least one label or folder/);
  });

  it("routes allowSend=true through the confirmation callback and keeps plain buttons direct", () => {
    const keyboard = menu.buildFieldKeyboard(
      addon,
      { allowSend: false, smtpSecurity: "starttls" },
      630868685,
      "allowSend",
      addon.manifest!.config!.allowSend!,
    );
    expect(JSON.stringify(keyboard)).toContain("addon:set:mail:630868685:allowSend:true");
    expect(JSON.stringify(keyboard)).toContain("addon:set:mail:630868685:allowSend:false");
    expect(menu.ADDONS_SET_CONFIRM).toBe("addon:setconfirm");
  });
});
