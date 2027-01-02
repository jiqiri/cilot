import { fail } from "../shared/errors.js";
import {
  loadContactBook,
  resolveContactReference,
  type Contact,
} from "../shared/contacts.js";

/**
 * Resolve `contact:<name or alias>` recipient entries inside the add-on.
 *
 * Raw addresses stay untouched and work exactly as before. A contact send is resolved here
 * before SMTP validation; ambiguity and missing contacts fail with stable codes that list
 * only contact names (never email addresses), so the model can ask the user which contact
 * they meant and never learns the address.
 */

export interface ContactRecipient {
  name: string;
  email: string;
}

export interface RecipientInput {
  to: string[];
  cc: string[];
  bcc: string[];
}

export interface ResolvedRecipients {
  to: string[];
  cc: string[];
  bcc: string[];
  contacts: ContactRecipient[];
}

function isContactReference(value: string): boolean {
  return /^contact:/i.test(value.trim());
}

function displayNames(contacts: Contact[]): string {
  return contacts.map((contact) => contact.name).join(", ");
}

export function resolveRecipients(
  configRoot: string,
  accountId: string,
  input: RecipientInput,
): ResolvedRecipients {
  const entries = [...input.to, ...input.cc, ...input.bcc];
  if (!entries.some((entry) => isContactReference(entry))) {
    return { to: input.to, cc: input.cc, bcc: input.bcc, contacts: [] };
  }

  const book = loadContactBook(configRoot, accountId);
  const contactsByEmail = new Map<string, ContactRecipient>();
  const resolveList = (values: string[], field: string): string[] =>
    values.map((value, index) => {
      const trimmed = value.trim();
      if (!isContactReference(trimmed)) return value;
      const reference = trimmed.slice("contact:".length).trim();
      if (!reference) {
        fail(
          "invalid_config",
          `Argument "${field}[${index}]" has an empty contact reference.`,
        );
      }
      const result = resolveContactReference(book, reference);
      if (result.kind === "none") {
        fail(
          "contact_not_found",
          "No contact matches that name or alias. Ask the user for the exact contact name configured by the admin, or use a raw email address.",
        );
      }
      if (result.kind === "ambiguous") {
        fail(
          "contact_ambiguous",
          `Multiple contacts match: ${displayNames(result.contacts)}. Ask the user which contact to use; do not guess or send.`,
        );
      }
      const contact = result.contact;
      const emailKey = contact.email.trim().toLowerCase();
      if (!contactsByEmail.has(emailKey)) {
        contactsByEmail.set(emailKey, { name: contact.name, email: contact.email });
      }
      return contact.email;
    });

  const to = resolveList(input.to, "to");
  const cc = resolveList(input.cc, "cc");
  const bcc = resolveList(input.bcc, "bcc");
  return { to, cc, bcc, contacts: [...contactsByEmail.values()] };
}

/**
 * Replace any resolved contact address in an SMTP result with its contact label. Raw
 * addresses supplied by the user stay as they are; a contact address is never returned.
 */
export function maskContactAddresses(
  values: string[],
  contacts: ContactRecipient[],
): string[] {
  if (contacts.length === 0) return values;
  const labels = new Map(
    contacts.map((contact) => [contact.email.trim().toLowerCase(), contact.name]),
  );
  return values.map((value) => {
    const text = String(value);
    const angled = /<([^<>]+)>/.exec(text);
    const address = (angled?.[1] ?? text).trim().toLowerCase();
    return labels.get(address) ?? text;
  });
}
