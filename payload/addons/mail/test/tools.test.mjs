import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

/**
 * Tool-level guards for mail_send that must fail before any network connection: the disabled
 * profile, the missing confirmation, and the audit log containing no message arguments.
 * The SMTP wire flow itself is covered in smtp.test.mjs.
 */

let root = "";
let workspace = "";
let configRoot = "";
let stateRoot = "";
let previous = {};

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "cilot-addon-tools-"));
  const userRoot = path.join(root, "users");
  workspace = path.join(userRoot, "123", "projects");
  configRoot = path.join(root, "config");
  stateRoot = path.join(root, "state");
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(path.join(configRoot, "users", "123"), { recursive: true });
  fs.writeFileSync(
    path.join(configRoot, "policy.json"),
    JSON.stringify({ version: 1, default: "admin-only", users: { "123": { grant: "use" } } }),
  );
  fs.writeFileSync(
    path.join(configRoot, "users", "123", "secrets.env"),
    "MAIL_IMAP_HOST=imap.example.com\nMAIL_SMTP_PASSWORD=top-secret-password\n",
  );

  previous = {
    cwd: process.cwd(),
    userRoot: process.env.CILOT_USER_ROOT,
    configRoot: process.env.CILOT_ADDON_CONFIG_ROOT,
    stateRoot: process.env.CILOT_ADDON_STATE_ROOT,
    addonId: process.env.CILOT_ADDON_ID,
  };
  process.env.CILOT_USER_ROOT = userRoot;
  process.env.CILOT_ADDON_CONFIG_ROOT = configRoot;
  process.env.CILOT_ADDON_STATE_ROOT = stateRoot;
  process.env.CILOT_ADDON_ID = "mail";
  process.chdir(workspace);
});

after(() => {
  process.chdir(previous.cwd);
  for (const [key, value] of [
    ["CILOT_USER_ROOT", previous.userRoot],
    ["CILOT_ADDON_CONFIG_ROOT", previous.configRoot],
    ["CILOT_ADDON_STATE_ROOT", previous.stateRoot],
    ["CILOT_ADDON_ID", previous.addonId],
  ]) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

function writeProfile(allowSend) {
  fs.writeFileSync(
    path.join(configRoot, "users", "123", "config.json"),
    JSON.stringify({ allowSend }),
  );
}

function auditLines() {
  const file = path.join(stateRoot, "audit.log");
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const args = {
  to: ["alice@example.com"],
  subject: "Confidential subject",
  text: "Secret body text",
  confirm: true,
};

describe("mail_send tool guards", () => {
  it("refuses sends while allowSend is off and logs no message details", async () => {
    writeProfile(false);
    const { tools } = await import("../dist/tools.js");
    const send = tools.find((tool) => tool.name === "send");
    assert.ok(send);
    await assert.rejects(
      () => send.run(args, { signal: new AbortController().signal }),
      (error) => error.message.startsWith("not_configured:"),
    );
    const entries = auditLines();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].tool, "mail_send");
    assert.equal(entries[0].ok, false);
    assert.equal(entries[0].code, "not_configured");
    const raw = fs.readFileSync(path.join(stateRoot, "audit.log"), "utf8");
    assert.doesNotMatch(raw, /alice@example\.com|Confidential|Secret body|top-secret-password/);
  });

  it("requires confirm=true even when the admin enabled sending", async () => {
    writeProfile(true);
    const { tools } = await import("../dist/tools.js");
    const send = tools.find((tool) => tool.name === "send");
    assert.ok(send);
    await assert.rejects(
      () => send.run({ ...args, confirm: false }, { signal: new AbortController().signal }),
      (error) => error.message.startsWith("confirmation_required:"),
    );
    await assert.rejects(
      () => {
        const { confirm, ...withoutConfirm } = args;
        return send.run(withoutConfirm, { signal: new AbortController().signal });
      },
      (error) => error.message.startsWith("confirmation_required:"),
    );
    const entries = auditLines();
    assert.equal(entries.at(-1)?.code, "confirmation_required");
    const raw = fs.readFileSync(path.join(stateRoot, "audit.log"), "utf8");
    assert.doesNotMatch(raw, /alice@example\.com|Confidential|Secret body|top-secret-password/);
  });

  it("refuses ambiguous contacts before any SMTP connection and hides addresses", async () => {
    writeProfile(true);
    fs.writeFileSync(
      path.join(configRoot, "users", "123", "contacts.json"),
      JSON.stringify({
        version: 1,
        contacts: [
          { name: "Anh T", aliases: ["anh T"], email: "hidden-one@example.com" },
          { name: "Anh T Market", aliases: ["anh T"], email: "hidden-two@example.com" },
        ],
      }),
    );
    const { tools } = await import("../dist/tools.js");
    const send = tools.find((tool) => tool.name === "send");
    assert.ok(send);
    await assert.rejects(
      () =>
        send.run(
          { ...args, to: ["contact:anh T"] },
          { signal: new AbortController().signal },
        ),
      (error) => {
        assert.match(error.message, /^contact_ambiguous:/);
        assert.match(error.message, /Anh T/);
        assert.equal(error.message.includes("hidden-one@example.com"), false);
        assert.equal(error.message.includes("hidden-two@example.com"), false);
        return true;
      },
    );
    const entries = auditLines();
    assert.equal(entries.at(-1)?.tool, "mail_send");
    assert.equal(entries.at(-1)?.ok, false);
    assert.equal(entries.at(-1)?.code, "contact_ambiguous");
    const raw = fs.readFileSync(path.join(stateRoot, "audit.log"), "utf8");
    assert.doesNotMatch(
      raw,
      /hidden-one@example\.com|hidden-two@example\.com|alice@example\.com|Secret body/,
    );
  });
});
