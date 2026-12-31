import { promises as fs } from "node:fs";
import path from "node:path";
import nodemailer from "nodemailer";
import type { SendMailOptions } from "nodemailer";
import { AddonError, fail } from "../shared/errors.js";
import { requireSecret, type Secrets } from "../shared/secrets.js";
import type { Profile } from "../shared/profile.js";
import { takeSendBudget } from "../shared/rate-limit.js";

/**
 * Opt-in SMTP sending.
 *
 * Providers differ in how they *show* the settings (Dynadot calls them Smtp Host / Smtp Port /
 * Smtp Connection Type / Smtp Authentication Type / Smtp Username / Smtp Password; Gmail and
 * Outlook show the same host, port, TLS mode, username and password), but the SMTP protocol
 * and the message payload are identical. One generic transport therefore covers all of them;
 * no provider-specific payload fields are needed. OAuth2 is deliberately not implemented:
 * this version supports username + password/app-password authentication only.
 *
 * Safety properties enforced here rather than left to the prompt:
 *   - `allowSend` must be true in the profile (default false);
 *   - TLS 1.2+ is mandatory (implicit TLS or mandatory STARTTLS, never cleartext);
 *   - recipients, subject, body and attachments are bounded;
 *   - attachments must be regular files inside the account's workspace;
 *   - a separate hourly send budget is consumed per account;
 *   - failures never include the message body or a credential.
 */

export const MAX_SUBJECT_CHARS = 500;
export const MAX_BODY_CHARS = 20_000;
export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_TOTAL_BYTES = 25 * 1024 * 1024;

export type SmtpSecurity = "starttls" | "tls";

export interface Mailbox {
  name?: string;
  address: string;
}

export interface OutgoingMailInput {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  attachments?: string[];
}

export interface ResolvedAttachment {
  filename: string;
  content: Buffer;
}

export interface ValidatedMail {
  to: Mailbox[];
  cc: Mailbox[];
  bcc: Mailbox[];
  subject: string;
  text: string;
  attachments: ResolvedAttachment[];
  totalRecipients: number;
}

export interface SmtpSettings {
  host: string;
  port: number;
  security: SmtpSecurity;
  authMethod?: string;
  user: string;
  pass: string;
  from: Mailbox;
  maxRecipients: number;
}

export interface SendResult {
  messageId: string;
  accepted: string[];
  rejected: string[];
  bytes: number;
}

const EMAIL_RE =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

function hasControl(value: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(value);
}

/** Parse one plain mailbox or `Display Name <address>`; never a comma-separated list. */
export function parseMailbox(value: string, label = "address"): Mailbox {
  const raw = value.trim();
  if (!raw || raw.length > 320 || hasControl(raw)) {
    fail("invalid_config", `${label} is not a valid email address.`);
  }
  if (raw.includes(",") || raw.includes(";")) {
    fail("invalid_config", `${label} must contain exactly one email address.`);
  }

  let name: string | undefined;
  let address = raw;
  const angled = /^(.*?)\s*<([^<>]+)>$/.exec(raw);
  if (angled) {
    name = angled[1]?.trim().replace(/^"(.*)"$/, "$1").trim() || undefined;
    address = angled[2]?.trim() ?? "";
    if (name && (/[<>"]/.test(name) || name.length > 120)) {
      fail("invalid_config", `${label} has an invalid display name.`);
    }
  }

  const at = address.lastIndexOf("@");
  if (
    at < 1 ||
    address.length > 254 ||
    address.slice(0, at).length > 64 ||
    !EMAIL_RE.test(address)
  ) {
    fail("invalid_config", `${label} is not a valid email address.`);
  }

  return { ...(name ? { name } : {}), address };
}

function addressList(value: unknown, label: string, required: boolean): Mailbox[] {
  if (value === undefined || value === null) {
    if (required) fail("invalid_config", `Argument "${label}" must be a non-empty list of email addresses.`);
    return [];
  }
  if (!Array.isArray(value)) {
    fail("invalid_config", `Argument "${label}" must be a list of email addresses.`);
  }
  if (required && value.length === 0) {
    fail("invalid_config", `Argument "${label}" must be a non-empty list of email addresses.`);
  }

  const result: Mailbox[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "string") {
      fail("invalid_config", `Argument "${label}[${index}]" must be a string email address.`);
    }
    const mailbox = parseMailbox(entry, `${label}[${index}]`);
    const key = mailbox.address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(mailbox);
  }
  return result;
}

function inside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(`${root}${path.sep}`);
}

async function resolveAttachments(
  workspace: string,
  rawPaths: unknown,
  profile: Profile,
): Promise<ResolvedAttachment[]> {
  if (rawPaths === undefined || rawPaths === null) return [];
  if (!Array.isArray(rawPaths)) {
    fail("invalid_config", 'Argument "attachments" must be a list of workspace-relative file paths.');
  }
  if (rawPaths.length > MAX_ATTACHMENTS) {
    fail("invalid_config", `A message may have at most ${MAX_ATTACHMENTS} attachments.`);
  }
  if (rawPaths.length === 0) return [];

  const perFileMB = Math.min(25, Math.max(1, Number(profile.sendAttachmentMaxMB ?? 10)));
  const perFileLimit = perFileMB * 1024 * 1024;
  let root: string;
  try {
    root = await fs.realpath(workspace);
  } catch {
    fail("upstream_error", "The workspace directory could not be resolved.");
  }

  const attachments: ResolvedAttachment[] = [];
  let total = 0;
  for (const [index, entry] of rawPaths.entries()) {
    if (typeof entry !== "string" || !entry.trim() || hasControl(entry)) {
      fail("invalid_config", `Argument "attachments[${index}]" must be a workspace-relative file path.`);
    }
    const candidate = path.resolve(root, entry);
    if (!inside(root, candidate) || candidate === root) {
      fail("not_granted", `Attachment "${entry}" is outside the workspace.`);
    }
    let real: string;
    try {
      real = await fs.realpath(candidate);
    } catch {
      fail("invalid_config", `Attachment "${entry}" does not exist.`);
    }
    if (!inside(root, real) || real === root) {
      fail("not_granted", `Attachment "${entry}" is outside the workspace.`);
    }
    let info;
    try {
      info = await fs.stat(real);
    } catch {
      fail("invalid_config", `Attachment "${entry}" could not be read.`);
    }
    if (!info.isFile()) {
      fail("invalid_config", `Attachment "${entry}" is not a regular file.`);
    }
    if (info.size > perFileLimit) {
      fail("too_large", `Attachment "${path.basename(real)}" is larger than ${perFileMB} MB.`);
    }
    let content: Buffer;
    try {
      content = await fs.readFile(real);
    } catch {
      fail("upstream_error", `Attachment "${path.basename(real)}" could not be read.`);
    }
    if (content.length > perFileLimit) {
      fail("too_large", `Attachment "${path.basename(real)}" is larger than ${perFileMB} MB.`);
    }
    total += content.length;
    if (total > MAX_ATTACHMENT_TOTAL_BYTES) {
      fail("too_large", "Attachments total more than 25 MB.");
    }
    const filename =
      path.basename(real).replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120) || "attachment";
    attachments.push({ filename, content });
  }
  return attachments;
}

export async function validateOutgoing(
  profile: Profile,
  input: OutgoingMailInput,
  workspace: string,
): Promise<ValidatedMail> {
  const maxRecipients = Math.min(20, Math.max(1, Number(profile.sendMaxRecipients ?? 5)));
  const to = addressList(input.to, "to", true);
  const cc = addressList(input.cc, "cc", false);
  const bcc = addressList(input.bcc, "bcc", false);
  const totalRecipients = to.length + cc.length + bcc.length;
  if (totalRecipients > maxRecipients) {
    fail(
      "invalid_config",
      `A message may have at most ${maxRecipients} recipients (to, cc and bcc combined).`,
    );
  }

  if (typeof input.subject !== "string") {
    fail("invalid_config", 'Argument "subject" must be a string.');
  }
  const subject = input.subject.trim();
  if (!subject) fail("invalid_config", "The subject cannot be empty.");
  if (hasControl(subject)) fail("invalid_config", "The subject cannot contain line breaks or control characters.");
  if (subject.length > MAX_SUBJECT_CHARS) {
    fail("too_large", `The subject is limited to ${MAX_SUBJECT_CHARS} characters.`);
  }

  if (typeof input.text !== "string") {
    fail("invalid_config", 'Argument "text" must be a string.');
  }
  const text = input.text.trim();
  if (!text) fail("invalid_config", "The message body cannot be empty.");
  if (text.length > MAX_BODY_CHARS) {
    fail("too_large", `The message body is limited to ${MAX_BODY_CHARS} characters.`);
  }

  const attachments = await resolveAttachments(workspace, input.attachments, profile);
  return { to, cc, bcc, subject, text, attachments, totalRecipients };
}

export function resolveSmtpSettings(secrets: Secrets, profile: Profile): SmtpSettings {
  const host = requireSecret(secrets, "MAIL_SMTP_HOST").trim();
  if (!host || /[\s\u0000-\u001f\u007f]/.test(host)) {
    fail("invalid_config", "MAIL_SMTP_HOST is not a valid SMTP hostname.");
  }
  const security: SmtpSecurity = profile.smtpSecurity === "tls" ? "tls" : "starttls";
  const defaultPort = security === "tls" ? 465 : 587;
  const portRaw = secrets.MAIL_SMTP_PORT?.trim();
  const port = portRaw ? Number(portRaw) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    fail("invalid_config", "MAIL_SMTP_PORT is not a valid port.");
  }

  const user = requireSecret(secrets, "MAIL_SMTP_USER").trim();
  if (!user || /[\u0000-\u001f\u007f]/.test(user)) {
    fail("invalid_config", "MAIL_SMTP_USER is not a valid SMTP username.");
  }
  const pass = requireSecret(secrets, "MAIL_SMTP_PASSWORD");
  const fromRaw = secrets.MAIL_SMTP_FROM?.trim() || user;
  const from = parseMailbox(fromRaw, "MAIL_SMTP_FROM");

  const authMethod =
    profile.smtpAuth === "plain"
      ? "PLAIN"
      : profile.smtpAuth === "login"
        ? "LOGIN"
        : profile.smtpAuth === "cram-md5"
          ? "CRAM-MD5"
          : undefined;

  return {
    host,
    port,
    security,
    ...(authMethod ? { authMethod } : {}),
    user,
    pass,
    from,
    maxRecipients: Math.min(20, Math.max(1, Number(profile.sendMaxRecipients ?? 5))),
  };
}

function createSmtpTransport(settings: SmtpSettings) {
  return nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.security === "tls",
    requireTLS: settings.security === "starttls",
    ignoreTLS: false,
    opportunisticTLS: false,
    auth: {
      user: settings.user,
      pass: settings.pass,
      ...(settings.authMethod ? { method: settings.authMethod } : {}),
    },
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 45_000,
    tls: {
      minVersion: "TLSv1.2",
      // Certificate verification is on. Respect Node's documented global opt-out for local
      // test certificates, exactly as the POP3 client does.
      rejectUnauthorized: process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0",
    },
    logger: false,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
}

/** A short, credential-free reason. Never echo the SMTP server response or message body. */
function smtpFailure(error: unknown): string {
  const candidate = error as {
    code?: string;
    originalCode?: string;
    responseCode?: number;
  };
  const code = candidate?.code;
  const original = candidate?.originalCode;
  if (code === "EAUTH") {
    return "SMTP login was rejected. Check the SMTP username and password.";
  }
  if (
    code === "ETLS" ||
    code === "EPROTOCOL" ||
    (original &&
      /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|HOSTNAME/i.test(original))
  ) {
    return "SMTP TLS negotiation or certificate verification failed; the server must support TLS 1.2 or newer and STARTTLS when selected.";
  }
  if (code === "EENVELOPE") {
    return `The SMTP server rejected an address or message${candidate.responseCode ? ` (${candidate.responseCode})` : ""}.`;
  }
  if (code === "EMESSAGE") {
    return `The SMTP server rejected the message${candidate.responseCode ? ` (${candidate.responseCode})` : ""}.`;
  }
  return `SMTP connection or send failed${code ? ` (${code})` : ""}.`;
}

export async function sendSmtpMail(
  accountId: string,
  secrets: Secrets,
  profile: Profile,
  input: OutgoingMailInput,
  workspace: string,
): Promise<SendResult> {
  if (profile.allowSend !== true) {
    fail(
      "not_configured",
      "Sending mail is disabled for this profile. An admin can enable Allow sending mail in /addons.",
    );
  }

  const settings = resolveSmtpSettings(secrets, profile);
  const mail = await validateOutgoing(profile, input, workspace);

  const hourlyLimit = Math.min(60, Math.max(1, Number(profile.sendHourlyLimit ?? 10)));
  if (!takeSendBudget(accountId, hourlyLimit)) {
    fail(
      "rate_limited",
      `The hourly send limit (${hourlyLimit}) for this mailbox was reached. Try again later or ask an admin to raise it.`,
    );
  }

  const transporter = createSmtpTransport(settings);
  try {
    const message: SendMailOptions = {
      from: settings.from,
      to: mail.to,
      ...(mail.cc.length > 0 ? { cc: mail.cc } : {}),
      ...(mail.bcc.length > 0 ? { bcc: mail.bcc } : {}),
      subject: mail.subject,
      text: mail.text,
      ...(mail.attachments.length > 0
        ? {
            attachments: mail.attachments.map((attachment) => ({
              filename: attachment.filename,
              content: attachment.content,
            })),
          }
        : {}),
    };
    const info = await transporter.sendMail(message);
    const accepted = Array.isArray(info.accepted) ? info.accepted.map(String) : [];
    const rejected = Array.isArray(info.rejected) ? info.rejected.map(String) : [];
    if (accepted.length === 0) {
      fail("upstream_error", "The SMTP server rejected every recipient.");
    }
    const bytes =
      Buffer.byteLength(mail.text, "utf8") +
      mail.attachments.reduce((sum, attachment) => sum + attachment.content.length, 0);
    return { messageId: info.messageId, accepted, rejected, bytes };
  } catch (error) {
    if (error instanceof AddonError) throw error;
    throw new AddonError("upstream_error", smtpFailure(error));
  } finally {
    try {
      transporter.close();
    } catch {
      // The transport may already be closed after a failed connect.
    }
  }
}

export async function verifySmtp(secrets: Secrets, profile: Profile): Promise<void> {
  const settings = resolveSmtpSettings(secrets, profile);
  const transporter = createSmtpTransport(settings);
  try {
    await transporter.verify();
  } catch (error) {
    if (error instanceof AddonError) throw error;
    throw new AddonError("upstream_error", smtpFailure(error));
  } finally {
    try {
      transporter.close();
    } catch {
      // Already closed.
    }
  }
}
