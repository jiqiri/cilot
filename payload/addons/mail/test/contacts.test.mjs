import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  contactsPath,
  loadContactBook,
  normalizeContactKey,
  resolveContactReference,
  saveContactBook,
} from "../dist/shared/contacts.js";
import { maskContactAddresses, resolveRecipients } from "../dist/mail/contacts.js";

let configRoot = "";

beforeEach(() => {
  configRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cilot-addon-contacts-"));
});

afterEach(() => {
  fs.rmSync(configRoot, { recursive: true, force: true });
});

function seed(contacts) {
  saveContactBook(configRoot, "123", contacts);
}

describe("contacts book storage", () => {
  it("stores owner-only JSON atomically and validates entries", () => {
    seed([
      { name: "Anh T", aliases: ["anh T", "Anh"], email: "secret@example.com" },
      { name: "Anh T Market", aliases: ["anh T"], email: "market@example.com" },
    ]);
    const file = contactsPath(configRoot, "123");
    const dir = path.dirname(file);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    const book = loadContactBook(configRoot, "123");
    assert.equal(book.contacts.length, 2);
    assert.equal(book.contacts[0].email, "secret@example.com");
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(parsed.version, 1);
    assert.equal(Array.isArray(parsed.contacts), true);
  });

  it("returns an empty book when the file does not exist", () => {
    assert.deepEqual(loadContactBook(configRoot, "missing"), { version: 1, contacts: [] });
  });

  it("reports a malformed or invalid file without echoing addresses", () => {
    const dir = path.join(configRoot, "users", "123");
    fs.mkdirSync(dir, { recursive: true });
    const secret = "leaked-value-not-an-email";
    fs.writeFileSync(
      path.join(dir, "contacts.json"),
      JSON.stringify({ contacts: [{ name: "A", aliases: [], email: secret }] }),
    );
    assert.throws(
      () => loadContactBook(configRoot, "123"),
      (error) => {
        assert.equal(error.code, "invalid_config");
        assert.equal(error.message.includes(secret), false);
        return true;
      },
    );

    fs.writeFileSync(path.join(dir, "contacts.json"), "{");
    assert.throws(
      () => loadContactBook(configRoot, "123"),
      (error) => error.code === "invalid_config",
    );
  });

  it("matches names and aliases exactly after trim, NFC and case-fold normalization", () => {
    assert.equal(normalizeContactKey("  ANH T "), "anh t");
    seed([
      { name: "Anh T", aliases: ["Anh", "T. Nguyễn"], email: "a@example.com" },
      { name: "Anh T Market", aliases: ["anh T"], email: "b@example.com" },
    ]);
    const book = loadContactBook(configRoot, "123");
    assert.equal(resolveContactReference(book, "anh t").kind, "ambiguous");
    assert.deepEqual(
      resolveContactReference(book, "anh t").contacts.map((contact) => contact.name),
      ["Anh T", "Anh T Market"],
    );
    const match = resolveContactReference(book, "  T. NGUYỄN ");
    assert.equal(match.kind, "match");
    assert.equal(match.contact.name, "Anh T");
    const alias = resolveContactReference(book, "ANH");
    assert.equal(alias.kind, "match");
    assert.equal(alias.contact.name, "Anh T");
    assert.equal(resolveContactReference(book, "anh x").kind, "none");
  });
});

describe("contact recipients", () => {
  it("leaves raw addresses untouched", () => {
    seed([{ name: "Anh T", aliases: ["anh T"], email: "secret@example.com" }]);
    const input = { to: ["raw@example.com"], cc: [], bcc: ["Other <c@example.com>"] };
    assert.deepEqual(resolveRecipients(configRoot, "123", input), {
      ...input,
      contacts: [],
    });
  });

  it("resolves contact references for to, cc and bcc", () => {
    seed([{ name: "Anh T", aliases: ["anh T"], email: "secret@example.com" }]);
    const resolved = resolveRecipients(configRoot, "123", {
      to: ["contact:anh t", "raw@example.com"],
      cc: ["CONTACT:Anh T"],
      bcc: [],
    });
    assert.deepEqual(resolved.to, ["secret@example.com", "raw@example.com"]);
    assert.deepEqual(resolved.cc, ["secret@example.com"]);
    assert.deepEqual(resolved.contacts, [{ name: "Anh T", email: "secret@example.com" }]);
  });

  it("fails ambiguous and missing references with stable codes and no addresses", () => {
    seed([
      { name: "Anh T", aliases: ["anh T"], email: "first@example.com" },
      { name: "Anh T accountant", aliases: ["anh T"], email: "second@example.com" },
    ]);
    assert.throws(
      () => resolveRecipients(configRoot, "123", { to: ["contact:anh T"], cc: [], bcc: [] }),
      (error) => {
        assert.equal(error.code, "contact_ambiguous");
        assert.match(error.message, /Anh T/);
        assert.match(error.message, /Anh T accountant/);
        assert.equal(error.message.includes("first@example.com"), false);
        assert.equal(error.message.includes("second@example.com"), false);
        return true;
      },
    );
    assert.throws(
      () => resolveRecipients(configRoot, "123", { to: ["contact:nobody"], cc: [], bcc: [] }),
      (error) => {
        assert.equal(error.code, "contact_not_found");
        return true;
      },
    );
  });

  it("masks resolved contact addresses in SMTP accepted/rejected lists", () => {
    const contacts = [{ name: "Anh T", email: "secret@example.com" }];
    assert.deepEqual(
      maskContactAddresses(
        ["secret@example.com", "SECRET@example.com", "raw@example.com", "Anh T <secret@example.com>"],
        contacts,
      ),
      ["Anh T", "Anh T", "raw@example.com", "Anh T"],
    );
    assert.deepEqual(maskContactAddresses(["secret@example.com"], []), ["secret@example.com"]);
  });
});
