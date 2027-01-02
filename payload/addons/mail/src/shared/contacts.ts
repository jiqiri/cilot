import fs from "node:fs";
import path from "node:path";
import { fail } from "./errors.js";

/**
 * The private per-account contacts book.
 *
 * Contacts live next to the profile and credentials, never in the workspace, the repo or the
 * default config. A tool can resolve a name or alias to an address here, but only the
 * add-on sees the address; tool results, errors and audit lines carry the contact label
 * instead. The file is owner-only (0600) and written atomically.
 */

export interface Contact {
  name: string;
  aliases: string[];
  email: string;
}

export interface ContactBook {
  version: 1;
  contacts: Contact[];
}

export const MAX_CONTACTS = 200;
export const MAX_NAME_CHARS = 120;
export const MAX_ALIAS_CHARS = 80;
export const MAX_ALIASES = 20;

const EMAIL_RE =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasControl(value: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(value);
}

/** Exact match key: trim, Unicode NFC, case-insensitive. Never fuzzy. */
export function normalizeContactKey(value: string): string {
  return value.normalize("NFC").trim().toLowerCase();
}

export function contactsPath(configRoot: string, accountId: string): string {
  return path.join(configRoot, "users", accountId, "contacts.json");
}

function validateEmail(value: unknown, label: string): string {
  if (typeof value !== "string") {
    fail("invalid_config", `${label} must be a string.`);
  }
  const email = value.trim();
  const at = email.lastIndexOf("@");
  if (
    !email ||
    email.length > 254 ||
    hasControl(email) ||
    email.includes(",") ||
    email.includes(";") ||
    at < 1 ||
    at !== email.indexOf("@") ||
    email.slice(0, at).length > 64 ||
    !EMAIL_RE.test(email)
  ) {
    fail("invalid_config", `${label} is not a valid email address.`);
  }
  return email;
}

function validateName(value: unknown, label: string): string {
  if (typeof value !== "string") {
    fail("invalid_config", `${label} must be a string.`);
  }
  const name = value.normalize("NFC").trim();
  if (!name || name.length > MAX_NAME_CHARS || hasControl(name) || name.includes("|")) {
    fail(
      "invalid_config",
      `${label} must be non-empty, at most ${MAX_NAME_CHARS} characters, without line breaks or "|".`,
    );
  }
  return name;
}

function validateAliases(value: unknown, label: string, name: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    fail("invalid_config", `${label} must be a list of strings.`);
  }
  if (value.length > MAX_ALIASES) {
    fail("invalid_config", `${label} has too many aliases (limit ${MAX_ALIASES}).`);
  }
  const seen = new Set<string>([normalizeContactKey(name)]);
  const aliases: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      fail("invalid_config", `${label} must contain only strings.`);
    }
    const alias = entry.normalize("NFC").trim();
    if (!alias) continue;
    if (alias.length > MAX_ALIAS_CHARS || hasControl(alias) || alias.includes("|")) {
      fail(
        "invalid_config",
        `${label} has an invalid alias (limit ${MAX_ALIAS_CHARS} characters, no line breaks or "|").`,
      );
    }
    const key = normalizeContactKey(alias);
    if (seen.has(key)) continue;
    seen.add(key);
    aliases.push(alias);
  }
  return aliases;
}

export function validateContact(raw: unknown, label: string): Contact {
  if (!isRecord(raw)) {
    fail("invalid_config", `${label} must be an object.`);
  }
  const name = validateName(raw.name, `${label}.name`);
  const aliases = validateAliases(raw.aliases, `${label}.aliases`, name);
  const email = validateEmail(raw.email, `${label}.email`);
  return { name, aliases, email };
}

export function normalizeContactBook(raw: unknown): ContactBook {
  if (!isRecord(raw)) {
    fail("invalid_config", "contacts.json must contain an object.");
  }
  if (raw.version !== undefined && raw.version !== 1) {
    fail("invalid_config", "contacts.json has an unsupported version.");
  }
  if (!Array.isArray(raw.contacts)) {
    fail("invalid_config", "contacts.json must contain a contacts list.");
  }
  if (raw.contacts.length > MAX_CONTACTS) {
    fail("invalid_config", `contacts.json has too many contacts (limit ${MAX_CONTACTS}).`);
  }
  const contacts = raw.contacts.map((entry, index) =>
    validateContact(entry, `contacts[${index}]`),
  );
  return { version: 1, contacts };
}

/** Read the book once per call. Missing means empty; malformed fails closed. */
export function loadContactBook(configRoot: string, accountId: string): ContactBook {
  const file = contactsPath(configRoot, accountId);
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { version: 1, contacts: [] };
    }
    fail("upstream_error", "The contacts file could not be read.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail("invalid_config", "contacts.json is not valid JSON.");
  }
  return normalizeContactBook(parsed);
}

export function saveContactBook(
  configRoot: string,
  accountId: string,
  contacts: Contact[],
): void {
  const directory = path.join(configRoot, "users", accountId);
  const file = contactsPath(configRoot, accountId);
  const temporary = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(directory, 0o700);
  } catch {
    // Permissions may be immutable on some filesystems; the write still stays owner-only.
  }
  fs.writeFileSync(temporary, `${JSON.stringify({ version: 1, contacts }, null, 2)}\n`, {
    mode: 0o600,
  });
  fs.renameSync(temporary, file);
  fs.chmodSync(file, 0o600);
}

export type ContactMatch =
  | { kind: "none" }
  | { kind: "match"; contact: Contact }
  | { kind: "ambiguous"; contacts: Contact[] };

/** Resolve a name or alias by exact normalized equality against the whole book. */
export function resolveContactReference(book: ContactBook, reference: string): ContactMatch {
  const key = normalizeContactKey(reference);
  if (!key) return { kind: "none" };
  const matches: Contact[] = [];
  for (const contact of book.contacts) {
    const candidates = [contact.name, ...contact.aliases];
    if (candidates.some((candidate) => normalizeContactKey(candidate) === key)) {
      matches.push(contact);
    }
  }
  if (matches.length === 0) return { kind: "none" };
  if (matches.length === 1) return { kind: "match", contact: matches[0]! };
  return { kind: "ambiguous", contacts: matches };
}
