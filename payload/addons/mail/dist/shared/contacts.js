import fs from "node:fs";
import path from "node:path";
import { fail } from "./errors.js";
export const MAX_CONTACTS = 200;
export const MAX_NAME_CHARS = 120;
export const MAX_ALIAS_CHARS = 80;
export const MAX_ALIASES = 20;
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function hasControl(value) {
    return /[\u0000-\u001f\u007f]/.test(value);
}
/** Exact match key: trim, Unicode NFC, case-insensitive. Never fuzzy. */
export function normalizeContactKey(value) {
    return value.normalize("NFC").trim().toLowerCase();
}
export function contactsPath(configRoot, accountId) {
    return path.join(configRoot, "users", accountId, "contacts.json");
}
function validateEmail(value, label) {
    if (typeof value !== "string") {
        fail("invalid_config", `${label} must be a string.`);
    }
    const email = value.trim();
    const at = email.lastIndexOf("@");
    if (!email ||
        email.length > 254 ||
        hasControl(email) ||
        email.includes(",") ||
        email.includes(";") ||
        at < 1 ||
        at !== email.indexOf("@") ||
        email.slice(0, at).length > 64 ||
        !EMAIL_RE.test(email)) {
        fail("invalid_config", `${label} is not a valid email address.`);
    }
    return email;
}
function validateName(value, label) {
    if (typeof value !== "string") {
        fail("invalid_config", `${label} must be a string.`);
    }
    const name = value.normalize("NFC").trim();
    if (!name || name.length > MAX_NAME_CHARS || hasControl(name) || name.includes("|")) {
        fail("invalid_config", `${label} must be non-empty, at most ${MAX_NAME_CHARS} characters, without line breaks or "|".`);
    }
    return name;
}
function validateAliases(value, label, name) {
    if (value === undefined || value === null)
        return [];
    if (!Array.isArray(value)) {
        fail("invalid_config", `${label} must be a list of strings.`);
    }
    if (value.length > MAX_ALIASES) {
        fail("invalid_config", `${label} has too many aliases (limit ${MAX_ALIASES}).`);
    }
    const seen = new Set([normalizeContactKey(name)]);
    const aliases = [];
    for (const entry of value) {
        if (typeof entry !== "string") {
            fail("invalid_config", `${label} must contain only strings.`);
        }
        const alias = entry.normalize("NFC").trim();
        if (!alias)
            continue;
        if (alias.length > MAX_ALIAS_CHARS || hasControl(alias) || alias.includes("|")) {
            fail("invalid_config", `${label} has an invalid alias (limit ${MAX_ALIAS_CHARS} characters, no line breaks or "|").`);
        }
        const key = normalizeContactKey(alias);
        if (seen.has(key))
            continue;
        seen.add(key);
        aliases.push(alias);
    }
    return aliases;
}
export function validateContact(raw, label) {
    if (!isRecord(raw)) {
        fail("invalid_config", `${label} must be an object.`);
    }
    const name = validateName(raw.name, `${label}.name`);
    const aliases = validateAliases(raw.aliases, `${label}.aliases`, name);
    const email = validateEmail(raw.email, `${label}.email`);
    return { name, aliases, email };
}
export function normalizeContactBook(raw) {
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
    const contacts = raw.contacts.map((entry, index) => validateContact(entry, `contacts[${index}]`));
    return { version: 1, contacts };
}
/** Read the book once per call. Missing means empty; malformed fails closed. */
export function loadContactBook(configRoot, accountId) {
    const file = contactsPath(configRoot, accountId);
    let raw;
    try {
        raw = fs.readFileSync(file, "utf8");
    }
    catch (error) {
        if (error.code === "ENOENT") {
            return { version: 1, contacts: [] };
        }
        fail("upstream_error", "The contacts file could not be read.");
    }
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        fail("invalid_config", "contacts.json is not valid JSON.");
    }
    return normalizeContactBook(parsed);
}
export function saveContactBook(configRoot, accountId, contacts) {
    const directory = path.join(configRoot, "users", accountId);
    const file = contactsPath(configRoot, accountId);
    const temporary = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    try {
        fs.chmodSync(directory, 0o700);
    }
    catch {
        // Permissions may be immutable on some filesystems; the write still stays owner-only.
    }
    fs.writeFileSync(temporary, `${JSON.stringify({ version: 1, contacts }, null, 2)}\n`, {
        mode: 0o600,
    });
    fs.renameSync(temporary, file);
    fs.chmodSync(file, 0o600);
}
/** Resolve a name or alias by exact normalized equality against the whole book. */
export function resolveContactReference(book, reference) {
    const key = normalizeContactKey(reference);
    if (!key)
        return { kind: "none" };
    const matches = [];
    for (const contact of book.contacts) {
        const candidates = [contact.name, ...contact.aliases];
        if (candidates.some((candidate) => normalizeContactKey(candidate) === key)) {
            matches.push(contact);
        }
    }
    if (matches.length === 0)
        return { kind: "none" };
    if (matches.length === 1)
        return { kind: "match", contact: matches[0] };
    return { kind: "ambiguous", contacts: matches };
}
