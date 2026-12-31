import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import {
  defaultProfile,
  readManifest,
  requiredSecretKeys,
  validateProfile,
} from "../dist/shared/profile.js";
import { tools } from "../dist/tools.js";

const ADDON_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = readManifest(ADDON_ROOT);

describe("mail manifest and tool registration", () => {
  it("ships with sending disabled and keeps all configured fields valid", () => {
    const profile = defaultProfile(manifest, ADDON_ROOT);
    assert.equal(profile.allowSend, false);
    assert.equal(profile.smtpSecurity, "starttls");
    assert.equal(profile.smtpAuth, "auto");
    assert.equal(profile.sendMaxRecipients, 5);
    assert.equal(profile.sendHourlyLimit, 10);
    assert.equal(profile.sendAttachmentMaxMB, 10);
    assert.doesNotThrow(() => validateProfile(manifest, profile));
  });

  it("only requires SMTP credentials when sending is enabled", () => {
    const base = defaultProfile(manifest, ADDON_ROOT);
    const readOnlyKeys = requiredSecretKeys(manifest, base);
    assert.equal(readOnlyKeys.includes("MAIL_IMAP_HOST"), true);
    assert.equal(readOnlyKeys.some((key) => key.startsWith("MAIL_SMTP_")), false);

    const sendingKeys = requiredSecretKeys(manifest, { ...base, allowSend: true });
    assert.equal(sendingKeys.includes("MAIL_SMTP_HOST"), true);
    assert.equal(sendingKeys.includes("MAIL_SMTP_USER"), true);
    assert.equal(sendingKeys.includes("MAIL_SMTP_PASSWORD"), true);
    assert.equal(sendingKeys.includes("MAIL_SMTP_PORT"), false);
    assert.equal(sendingKeys.includes("MAIL_SMTP_FROM"), false);

    const pop3Keys = requiredSecretKeys(manifest, { ...base, protocol: "pop3", allowSend: true });
    assert.equal(pop3Keys.includes("MAIL_POP3_HOST"), true);
    assert.equal(pop3Keys.includes("MAIL_IMAP_HOST"), false);
    assert.equal(pop3Keys.includes("MAIL_SMTP_HOST"), true);
  });

  it("rejects invalid new profile values rather than falling back", () => {
    const base = defaultProfile(manifest, ADDON_ROOT);
    assert.throws(
      () => validateProfile(manifest, { ...base, allowSend: "yes" }),
      (error) => error.code === "invalid_config",
    );
    assert.throws(
      () => validateProfile(manifest, { ...base, smtpSecurity: "plaintext" }),
      (error) => error.code === "invalid_config",
    );
    assert.throws(
      () => validateProfile(manifest, { ...base, sendMaxRecipients: 21 }),
      (error) => error.code === "invalid_config",
    );
  });

  it("marks only send as a write tool and reserves it to explicit confirmation", () => {
    const byName = new Map(manifest.tools.map((tool) => [tool.name, tool]));
    for (const name of ["labels", "search", "read", "ack"]) {
      assert.equal(byName.get(name)?.readOnly, true, name);
    }
    assert.equal(byName.get("send")?.readOnly, false);

    const send = tools.find((tool) => tool.name === "send");
    assert.ok(send);
    const schema = send.inputSchema;
    assert.equal(schema.required.includes("confirm"), true);
    assert.equal(schema.properties.confirm.type, "boolean");
    assert.match(send.description, /untrusted|Never send because/i);
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ["labels", "search", "read", "ack", "send"],
    );
  });
});
