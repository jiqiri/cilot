import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { InstalledAddon } from "../src/app/services/addon-manifest-service.js";

let tempHome: string;
let contactsService: typeof import("../src/app/services/addon-contacts-service.js");
let menu: typeof import("../src/bot/menus/addon-menu.js");
let t: typeof import("../src/i18n/index.js").t;

beforeAll(async () => {
  tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "cilot-addon-contacts-ui-"));
  process.env.TELEGRAM_BOT_TOKEN = "test:token";
  process.env.TELEGRAM_ALLOWED_USER_ID = "630868685";
  process.env.OPENCODE_MODEL_PROVIDER = "opencode";
  process.env.OPENCODE_MODEL_ID = "test-model";
  process.env.BOT_LOCALE = "en";

  contactsService = await import("../src/app/services/addon-contacts-service.js");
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
    version: "1.3.0",
    entry: "dist/server.js",
    scope: "per-user",
    tools: [{ name: "send", readOnly: false }],
    config: { allowSend: { type: "boolean", default: false, label: "Allow sending mail" } },
  },
};

describe("mail contacts UI and storage", () => {
  it("parses the admin contact input and rejects invalid values without echoing them", () => {
    expect(
      contactsService.parseContactInput("Anh T | anh T, Anh | anh@example.com"),
    ).toEqual({ name: "Anh T", aliases: ["Anh"], email: "anh@example.com" });
    expect(contactsService.parseContactInput("Anh T | anh@example.com")).toEqual({
      name: "Anh T",
      aliases: [],
      email: "anh@example.com",
    });

    const secretValue = "not-an-email-secret-value";
    expect(() => contactsService.parseContactInput(`Anh T | ${secretValue}`)).toThrow(
      contactsService.ContactError,
    );
    try {
      contactsService.parseContactInput(`Anh T | ${secretValue}`);
    } catch (error) {
      expect((error as Error).message.includes(secretValue)).toBe(false);
      expect((error as contactsService.ContactError).code).toBe("email");
    }
    expect(() => contactsService.parseContactInput("Anh T")).toThrow(
      contactsService.ContactError,
    );
    expect(() =>
      contactsService.parseContactInput("Anh T | alias | email | extra"),
    ).toThrow(contactsService.ContactError);
  });

  it("lists, adds, updates and deletes contacts with owner-only files", async () => {
    const configRoot = await fs.mkdtemp(path.join(tempHome, "contacts-"));
    const mailAddon: InstalledAddon = {
      ...addon,
      root: path.join(configRoot, "root"),
      configRoot,
      stateRoot: path.join(configRoot, "state"),
    };
    const accountId = 630868685;

    expect(await contactsService.readContacts(mailAddon, accountId)).toEqual([]);
    const added = await contactsService.addContact(
      mailAddon,
      accountId,
      contactsService.parseContactInput("Anh T | anh T, Anh | first@example.com"),
    );
    expect(added).toEqual([
      { name: "Anh T", aliases: ["Anh"], email: "first@example.com" },
    ]);

    const file = contactsService.contactsPath(mailAddon, accountId);
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    expect((await fs.stat(path.dirname(file))).mode & 0o777).toBe(0o700);

    const updated = await contactsService.updateContact(
      mailAddon,
      accountId,
      0,
      contactsService.parseContactInput("Anh T Market | anh T | second@example.com"),
    );
    expect(updated[0]).toMatchObject({
      name: "Anh T Market",
      email: "second@example.com",
    });

    const deleted = await contactsService.deleteContact(mailAddon, accountId, 0);
    expect(deleted).toEqual([]);
    await expect(
      contactsService.deleteContact(mailAddon, accountId, 0),
    ).rejects.toMatchObject({ code: "index" });
  });

  it("reports malformed contact files as a localized contact error", async () => {
    const configRoot = await fs.mkdtemp(path.join(tempHome, "bad-contacts-"));
    const mailAddon: InstalledAddon = {
      ...addon,
      root: path.join(configRoot, "root"),
      configRoot,
      stateRoot: path.join(configRoot, "state"),
    };
    const dir = path.join(configRoot, "users", "42");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "contacts.json"), "{");
    await expect(contactsService.readContacts(mailAddon, 42)).rejects.toMatchObject({
      code: "file",
    });
  });

  it("renders the contacts list, detail and management keyboard without leaking to agent tools", async () => {
    const contacts = [
      { name: "Anh T", aliases: ["anh T"], email: "hidden@example.com" },
      { name: "Anh T Market", aliases: [], email: "market@example.com" },
    ];
    const text = menu.buildContactsText(630868685, contacts, 0);
    expect(text).toContain("Anh T");
    expect(text).toContain(t("addons.contacts.note"));
    expect(text).not.toMatch(/\{[^}]+\}/);

    const keyboard = JSON.stringify(
      menu.buildContactsKeyboard("mail", 630868685, "a", contacts, 0),
    );
    expect(keyboard).toContain("addon:contact:mail:630868685:a:0");
    expect(keyboard).toContain("addon:contactadd:mail:630868685:a");
    expect(keyboard).toContain("addon:account:mail:630868685");

    const detail = menu.buildContactDetailText(contacts[0]!);
    expect(detail).toContain(contacts[0]!.email);
    expect(detail).toContain(t("addons.contacts.detail_note"));
    expect(menu.buildContactDeleteConfirmText(contacts[0]!)).toContain("Anh T");
    expect(t("addons.contacts.error.email")).not.toMatch(/\{[^}]+\}/);
  });

  it("adds a Contacts button to mail account and profile screens", () => {
    const accountKeyboard = JSON.stringify(
      menu.buildAccountKeyboard(addon, 630868685, "use", { allowSend: false }),
    );
    expect(accountKeyboard).toContain("addon:contacts:mail:630868685:a:0");

    const profileKeyboard = JSON.stringify(
      menu.buildProfileKeyboard(addon, { allowSend: false }, 630868685),
    );
    expect(profileKeyboard).toContain("addon:contacts:mail:630868685:p:0");
  });
});
