import { promises as fs } from "node:fs";
import path from "node:path";
import type { InstalledAddon } from "./addon-manifest-service.js";

/**
 * Admin-managed private contacts book for the mail add-on.
 *
 * The add-on and the bot share this file (`users/<accountId>/contacts.json`); the bot is the
 * only writer. Email addresses never leave this storage except into the add-on's SMTP
 * envelope. Agent-facing tool results and audit lines carry only contact names/aliases.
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

export type ContactErrorCode =
  | "format"
  | "name"
  | "aliases"
  | "email"
  | "limit"
  | "file"
  | "index";

export class ContactError extends Error {
  constructor(readonly code: ContactErrorCode) {
    super(`contact_${code}`);
    this.name = "ContactError";
  }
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

export function normalizeContactKey(value: string): string {
  return value.normalize("NFC").trim().toLowerCase();
}

export function contactsPath(addon: InstalledAddon, accountId: number): string {
  return path.join(addon.configRoot, "users", String(accountId), "contacts.json");
}

function validateEmail(value: unknown): string {
  if (typeof value !== "string") throw new ContactError("email");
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
    throw new ContactError("email");
  }
  return email;
}

function validateName(value: unknown): string {
  if (typeof value !== "string") throw new ContactError("name");
  const name = value.normalize("NFC").trim();
  if (!name || name.length > MAX_NAME_CHARS || hasControl(name) || name.includes("|")) {
    throw new ContactError("name");
  }
  return name;
}

function validateAliases(value: unknown, name: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ContactError("aliases");
  if (value.length > MAX_ALIASES) throw new ContactError("aliases");
  const seen = new Set<string>([normalizeContactKey(name)]);
  const aliases: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") throw new ContactError("aliases");
    const alias = entry.normalize("NFC").trim();
    if (!alias) continue;
    if (alias.length > MAX_ALIAS_CHARS || hasControl(alias) || alias.includes("|")) {
      throw new ContactError("aliases");
    }
    const key = normalizeContactKey(alias);
    if (seen.has(key)) continue;
    seen.add(key);
    aliases.push(alias);
  }
  return aliases;
}

function validateContact(value: unknown): Contact {
  if (!isRecord(value)) throw new ContactError("file");
  const name = validateName(value.name);
  const aliases = validateAliases(value.aliases, name);
  const email = validateEmail(value.email);
  return { name, aliases, email };
}

export function parseContactInput(text: string): Contact {
  const parts = text.split("|").map((part) => part.trim());
  if (parts.length !== 2 && parts.length !== 3) throw new ContactError("format");
  const namePart = parts[0] ?? "";
  const aliasesPart = parts.length === 3 ? parts[1] ?? "" : "";
  const emailPart = parts.length === 3 ? parts[2] ?? "" : parts[1] ?? "";
  if (!namePart || !emailPart) throw new ContactError("format");

  const name = validateName(namePart);
  const aliases = validateAliases(
    aliasesPart
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean),
    name,
  );
  const email = validateEmail(emailPart);
  return { name, aliases, email };
}

export function formatContactInput(contact: Contact): string {
  return `${contact.name} | ${contact.aliases.join(", ")} | ${contact.email}`;
}

function parseBook(raw: unknown): Contact[] {
  if (!isRecord(raw)) throw new ContactError("file");
  if (raw.version !== undefined && raw.version !== 1) throw new ContactError("file");
  if (!Array.isArray(raw.contacts)) throw new ContactError("file");
  if (raw.contacts.length > MAX_CONTACTS) throw new ContactError("file");
  return raw.contacts.map((entry) => {
    try {
      return validateContact(entry);
    } catch (error) {
      if (error instanceof ContactError) throw new ContactError("file");
      throw error;
    }
  });
}

export async function readContacts(
  addon: InstalledAddon,
  accountId: number,
): Promise<Contact[]> {
  let raw: string;
  try {
    raw = await fs.readFile(contactsPath(addon, accountId), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new ContactError("file");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ContactError("file");
  }
  return parseBook(parsed);
}

async function writeContacts(
  addon: InstalledAddon,
  accountId: number,
  contacts: Contact[],
): Promise<Contact[]> {
  if (contacts.length > MAX_CONTACTS) throw new ContactError("limit");
  const normalized = contacts.map((contact) => validateContact(contact));
  const file = contactsPath(addon, accountId);
  const directory = path.dirname(file);
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await fs.chmod(directory, 0o700).catch(() => {});
  const book: ContactBook = { version: 1, contacts: normalized };
  await fs.writeFile(temporary, `${JSON.stringify(book, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temporary, file);
  await fs.chmod(file, 0o600).catch(() => {});
  return normalized;
}

export async function addContact(
  addon: InstalledAddon,
  accountId: number,
  input: Contact,
): Promise<Contact[]> {
  const contacts = await readContacts(addon, accountId);
  const contact = validateContact(input);
  if (contacts.length >= MAX_CONTACTS) throw new ContactError("limit");
  return writeContacts(addon, accountId, [...contacts, contact]);
}

export async function updateContact(
  addon: InstalledAddon,
  accountId: number,
  index: number,
  input: Contact,
): Promise<Contact[]> {
  const contacts = await readContacts(addon, accountId);
  if (!Number.isInteger(index) || index < 0 || index >= contacts.length) {
    throw new ContactError("index");
  }
  const contact = validateContact(input);
  const next = [...contacts];
  next[index] = contact;
  return writeContacts(addon, accountId, next);
}

export async function deleteContact(
  addon: InstalledAddon,
  accountId: number,
  index: number,
): Promise<Contact[]> {
  const contacts = await readContacts(addon, accountId);
  if (!Number.isInteger(index) || index < 0 || index >= contacts.length) {
    throw new ContactError("index");
  }
  const next = contacts.filter((_, current) => current !== index);
  return writeContacts(addon, accountId, next);
}
