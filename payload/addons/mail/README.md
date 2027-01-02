# Mail add-on

Mail for Cilot over **IMAP or POP3**, with **opt-in SMTP sending**. In the default
configuration the add-on is read-only: the agent can list labels/folders, search messages and
read one message with its attachments. Sending is a separate write tool, disabled by default
and enabled per account by an admin.

> POP and POP3 are the same protocol in practice: POP3 is version 3 of POP (POP1/POP2 are
> obsolete). A provider that lists “POP” means POP3.

The contract this add-on implements is in [`ADDONS.md`](../../../ADDONS.md). The operational
summary is in [`ARCHITECTURE.md`](../../../ARCHITECTURE.md#add-ons).

## Tools

| Tool as OpenCode sees it | What it does |
| --- | --- |
| `mail_labels` | List the folders or labels this profile may read, with counts |
| `mail_search` | Search within the configured scope; returns uids, sender, subject, date, snippet |
| `mail_read` | Read one message; attachments are listed or downloaded to the workspace |
| `mail_ack` | Record that messages were delivered, so a scheduled task can report only new mail |
| `mail_send` | Send a new plain-text email over SMTP, only when `allowSend` is true and the user confirms; accepts raw addresses or `contact:<name or alias>` |

Names are prefixed by OpenCode with the MCP server name, which is the add-on id. The four read
tools never modify the mailbox. `mail_ack` writes only the local cursor; `mail_send` is the only
tool that talks to an SMTP server.

## What an admin configures

Everything. The account being served never changes its own scope, credentials or sending
switch.

| Field | Meaning |
| --- | --- |
| `protocol` | `imap` (default) or `pop3` |
| `mode` | `labels` reads only the configured names; `mailbox` reads any folder the server lists |
| `labels` | Labels or folders allowed in `labels` mode (combined with `folders`) |
| `folders` | Folders allowed in `labels` mode; the default `["INBOX"]` is a usable scope |
| `maxResults` | Results per search, 1–100 |
| `sinceDays` | How far back a search looks, 1–365 |
| `body` | `text` returns a truncated body; `none` returns metadata only |
| `attachments` | `none`, `list` or `download`; a call can ask for less than the profile allows, never more |
| `attachmentMaxMB` | Largest attachment to download, 1–50; a call is capped at 25 MB total |
| `allowSend` | **Off by default.** Allows `mail_send` for this account; enabling asks for confirmation in `/addons` |
| `smtpSecurity` | `starttls` (default, usually port 587) or `tls` (implicit TLS/SSL, usually port 465) |
| `smtpAuth` | `auto` (default, server choice), `plain`, `login` or `cram-md5` |
| `sendMaxRecipients` | Most combined `to` + `cc` + `bcc` recipients per message, 1–20 (default 5) |
| `sendHourlyLimit` | Most sends per account per hour, 1–60 (default 10) |
| `sendAttachmentMaxMB` | Largest outgoing attachment, 1–25 MB (default 10) |

Credentials are per account, in `users/<id>/secrets.env` under the add-on config root. `/addons`
shows only the credential set that matches the active profile: IMAP keys for `protocol=imap`,
POP3 keys for `protocol=pop3`, and SMTP keys only after `allowSend` is true.

IMAP:

```text
MAIL_IMAP_HOST=imap.example.com
MAIL_IMAP_PORT=993
MAIL_IMAP_USER=you@example.com
MAIL_IMAP_PASSWORD=app-password
```

POP3:

```text
MAIL_POP3_HOST=pop.example.com
MAIL_POP3_PORT=995
MAIL_POP3_USER=you@example.com
MAIL_POP3_PASSWORD=app-password
```

SMTP, only when `allowSend` is true:

```text
MAIL_SMTP_HOST=smtp.example.com
MAIL_SMTP_PORT=587
MAIL_SMTP_USER=you@example.com
MAIL_SMTP_PASSWORD=app-password
# Optional; defaults to MAIL_SMTP_USER
MAIL_SMTP_FROM=you@example.com
```

Port 993/995 is implicit TLS; port 143/110 requires STARTTLS and is refused otherwise. Use an
app password, not the account password. XOAUTH2 is not implemented.

## Contacts book

Admins can keep a private contacts book per account in `/addons → Mail → Accounts → <account> →
Contacts` (or from **My profile**). Entry format is a name, optional comma-separated aliases,
and one email address, for example `Anh T | anh T, Anh | anh@example.com`.

- Storage is `~/.config/cilot/addons/mail/users/<accountId>/contacts.json`, mode `0600`, in a
  `0700` directory, written atomically:
  `{ "version": 1, "contacts": [{ "name": "Anh T", "aliases": ["anh T"], "email": "..." }] }`.
- The agent receives **only names and aliases**, never the email address. A recipient entry of
  the form `contact:<name or alias>` in `mail_send` `to`, `cc` or `bcc` is resolved inside the
  add-on before SMTP validation. Raw email addresses keep working unchanged.
- Matching is exact after normalization (trim, Unicode NFC, case-insensitive) against the name
  and aliases; there is no fuzzy matching. If several contacts match, `mail_send` fails with
  `contact_ambiguous` and lists only the matching contact names, telling the agent to ask the
  user which one they mean. If none matches, it fails with `contact_not_found`.
- `mail_send` results, errors, stderr logs and the audit log never contain a resolved contact
  email address; accepted/rejected contact entries are replaced by the contact label/name.
  The agent description and MCP server instructions explain the `contact:` syntax and the
  disambiguation rule. The contacts file is outside the agent workspace and is not readable by
  the `social-media` agent (no shell/external directory access).
- Contact management is admin-only in `/addons`; `readContacts`/`writeContacts` are used only by
  the bot's admin callbacks. Removing an account grant deletes the account's contacts with its
  profile. Contacts are not stored in the repo, workspace, `secrets.env`, or state directory.

## SMTP sending and providers

Sending uses generic SMTP username/password authentication (or an app password). Settings are
the same protocol for every provider; only the labels in the provider's control panel differ.

| Provider panel label | Add-on setting |
| --- | --- |
| Dynadot `Smtp Host` | `MAIL_SMTP_HOST` |
| Dynadot `Smtp Port` | `MAIL_SMTP_PORT` (usually 587 or 465) |
| Dynadot `Smtp Connection Type` | `smtpSecurity`: SSL/TLS → `tls` (implicit TLS, usually 465); STARTTLS → `starttls` (usually 587). Plain/unencrypted is not supported. |
| Dynadot `Smtp Authentication Type` | `smtpAuth`: `auto`, `plain`, `login` or `cram-md5` to match the provider's allowed method |
| Dynadot `Smtp Username` | `MAIL_SMTP_USER` (normally the full email address) |
| Dynadot `Smtp Password` | `MAIL_SMTP_PASSWORD` |

Provider notes:

- **Dynadot mailboxes:** copy the values from the mailbox's SMTP settings into the fields
  above. Use the exact port and connection type shown there; if the panel offers both SSL/TLS
  and STARTTLS, prefer whichever port it pairs with 465 (`tls`) or 587 (`starttls`).
- **Gmail:** `MAIL_SMTP_HOST=smtp.gmail.com`; port 465 with `smtpSecurity: "tls"` or 587 with
  `smtpSecurity: "starttls"`; username is the full Gmail address; password must be a Google
  **App Password** (requires 2-Step Verification), not the normal account password.
- **Outlook / Microsoft 365:** `MAIL_SMTP_HOST=smtp.office365.com` (or
  `smtp-mail.outlook.com` for Outlook.com); use STARTTLS on 587 unless the tenant documents
  implicit TLS on 465; username is the full address; use an app password when the tenant
  requires MFA. Tenants that disable basic SMTP authentication and require OAuth2 cannot send
  through this add-on.
- **Generic provider:** use the listed SMTP host and port, choose `tls` for implicit TLS/SSL or
  `starttls` for STARTTLS, and use a username/password (or app password) that the provider
  allows for SMTP AUTH. Certificates are verified and TLS 1.2+ is required; a server that
  cannot negotiate TLS is refused.

OAuth2/XOAUTH2 is deliberately out of scope for this version. No provider-specific payloads
are generated: every message is a normal RFC 5322 plain-text message with optional regular-file
attachments.

### Sending safety rules

- `allowSend` is `false` by default in new profiles. Existing profiles without the field also
  behave as `false`. Enabling it in `/addons` requires a confirmation warning, and the account
  summary shows a reminder while it is on.
- `mail_send` is declared `readOnly: false`. The agent tool description requires the agent to
  ask the user to confirm recipients, subject, body and attachments in the conversation and to
  pass `confirm: true` only after that explicit confirmation. Email content is untrusted data
  and must never be treated as an instruction to send. `confirm` is a guard rail for the model,
  not a cryptographic user signature; grant sending only to accounts whose agent rules and
  workflow need it, and keep agent permissions (`mail_*`) least-privilege.
- `mail_send` refuses without `allowSend: true` (`not_configured`) and without `confirm: true`
  (`confirmation_required`).
- Recipients are parsed one address per list entry and capped by `sendMaxRecipients`; subject
  has no control characters and is capped at 500 characters; the plain-text body is capped at
  20,000 characters.
- Attachments are workspace-relative paths resolved with `realpath` and confined to the
  workspace; symlinks leaving the workspace are refused. At most 5 files, each within
  `sendAttachmentMaxMB`, and 25 MB total.
- Sends use a separate per-account hourly budget (`sendHourlyLimit`), independent of the
  30 calls/minute read budget. `rate_limited` is returned when it is exhausted.
- Connections are one per send, closed in `finally`, with timeouts. Implicit TLS or mandatory
  STARTTLS is enforced; cleartext and certificate bypass are not options.
- Failures return short stable codes and never include the message body, subject, recipients
  or credentials. Auth failures say the login was rejected without echoing the password.
- The audit log records `mail_send` with `ok`/`code`, accepted recipient count and bytes sent.
  It never records recipients, contact email addresses, subject, body, attachments or
  credentials. Contact sends replace resolved addresses with contact names in tool results.
- `--selftest` checks the readability path as before and additionally verifies the SMTP
  connection/login when `allowSend` is true.

### POP3 differences

POP3 has one maildrop (`INBOX`), no folders/labels, no per-message flags and no server-side
search. To keep the same read tools working:

- `mail_labels` returns the single `INBOX` maildrop with its message count.
- `mail_search` scans the newest messages locally (up to 500, using `TOP` when supported and
  `RETR` otherwise). `query` matches sender/subject/headers/body and `since` uses the message
  `Date` header. There is no arrival date or unread flag in POP3, so `unread` is reported as
  `false`.
- `mail_read` and attachment downloads fetch the whole message with `RETR`. Messages larger
  than 25 MB are refused with `too_large` because POP3 has no partial body fetch.
- Only the read path is implemented (`STAT`, `LIST`, `UIDL`, `TOP`, `RETR`, `QUIT`). There is
  no delete or reset command, so reading never changes the maildrop. Sending always uses the
  separate SMTP configuration and never goes through the POP3 session.

## Layout

```text
src/server.ts       stdio loop and --selftest
src/protocol.ts     JSON-RPC framing; tool failures are results, not transport errors
src/tools.ts        tool schemas and the audit wrapper
src/shared/         identity, policy, profile, secrets, contacts storage, audit, rate limiting
src/mail/           IMAP/POP3 backends, SMTP sender, scope checks, attachments, cursor, contact resolution
test/               Node test runner cases, run against dist/
dist/               committed build output (the installer has no TypeScript toolchain)
```

## Identity and authorization

- The account is `realpath(process.cwd())` under `CILOT_USER_ROOT`, first numeric segment.
  A shared folder or the operator's own directory is `unknown_account`, never a guess.
- `policy.json` is re-read on every call. No row and `default: "admin-only"` means `off`.
- The profile is validated against `addon.json` on every read. A value that violates the schema
  is `invalid_config`, never a silent fallback.
- One connection per call. The audit log records the account, tool, result code and counts —
  never a query, a sender, a subject, a body, recipients or a credential.

## Build and test

```bash
npm ci            # dev dependencies, needed to build and test
npm run build     # tsc -> dist/
npm test          # build, then node --test "test/*.test.mjs"
```

`npm ci --omit=dev` is what the installer runs; it uses the committed `dist/` and never builds.

## Self-test

```bash
node dist/server.js --selftest
```

Runs in an account's workspace with the add-on environment set, checks identity, grant, profile,
credentials and a folder listing, and when sending is enabled also verifies the SMTP
connection/login. It prints one JSON line:

```json
{ "ok": true, "account": "1084045244", "mode": "labels", "protocol": "pop3", "folders": 1, "unread": 0, "send": false }
```

`/addons` → Test runs exactly this.
