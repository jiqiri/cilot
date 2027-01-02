#!/usr/bin/env node
import { createInterface } from "node:readline";
import { createProtocol } from "./protocol.js";
import { log, errorText } from "./shared/errors.js";
import { tools, manifestInfo } from "./tools.js";
import { resolveAccount } from "./shared/identity.js";
import { requireGrant } from "./shared/policy.js";
import { loadProfile, requiredSecretKeys } from "./shared/profile.js";
import { loadSecrets, haveAllRequired } from "./shared/secrets.js";
import { listFoldersFor, mailProtocol, verifySmtpFor } from "./mail/backend.js";
const SERVER_INSTRUCTIONS = "The admin may store a private contacts book for this mailbox in /addons, outside your workspace. Email addresses in the contacts book are hidden from you and must never be requested or guessed. When the user asks to mail someone by name or nickname without giving a raw address, try `contact:<name or alias>` in mail_send to/cc/bcc before asking for an email address; the add-on resolves it internally and returns only the contact label. Match by exact name or alias. If mail_send returns contact_ambiguous, show the listed contact names to the user and ask which one they mean; never guess or send. If it returns contact_not_found, tell the user no contact matches and ask for the exact configured name or a raw email address. Always show the contact name/alias as the recipient and get the user's explicit confirmation before setting confirm=true. Raw email addresses still work normally.";
/**
 * Two modes: the MCP server OpenCode starts, and `--selftest`, which `/addons → Test` runs.
 *
 * Stdout is protocol frames only. The console is redirected to stderr so a stray log from a
 * dependency cannot split a frame and break every later call in the session.
 */
async function selftest() {
    const result = { ok: false };
    try {
        const account = resolveAccount(manifestInfo.manifest.scope);
        result.account = account.id;
        if (!account.id)
            throw new Error("unknown_account: no personal workspace");
        requireGrant(manifestInfo.configRoot, account.id);
        const profile = loadProfile(manifestInfo.manifest, manifestInfo.addonRoot, manifestInfo.configRoot, account.id);
        const secrets = loadSecrets(manifestInfo.configRoot, manifestInfo.manifest.scope, account.id);
        const required = requiredSecretKeys(manifestInfo.manifest, profile);
        if (!haveAllRequired(secrets, required)) {
            throw new Error("missing_secret: required credentials are not set");
        }
        const folders = await listFoldersFor(secrets, profile);
        if (profile.allowSend === true) {
            await verifySmtpFor(secrets, profile);
        }
        result.ok = true;
        result.mode = profile.mode;
        result.protocol = mailProtocol(profile);
        result.send = profile.allowSend === true;
        result.folders = folders.length;
        result.unread = folders.reduce((sum, folder) => sum + (folder.unseen ?? 0), 0);
    }
    catch (error) {
        result.error = errorText(error);
    }
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 1);
}
function serve() {
    // Safety net: stdout is a protocol stream.
    // eslint-disable-next-line no-console
    console.log = (...args) => {
        process.stderr.write(`${args.map(String).join(" ")}\n`);
    };
    log(`mail add-on started (pid ${process.pid}, ${tools.length} tools)`);
    const protocol = createProtocol(tools, {
        write: (message) => process.stdout.write(`${JSON.stringify(message)}\n`),
        log,
    }, SERVER_INSTRUCTIONS);
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    lines.on("line", (line) => {
        const trimmed = line.trim();
        if (trimmed.length === 0)
            return;
        void protocol.handleLine(trimmed);
    });
    lines.on("close", () => {
        protocol.abortAll();
        process.exit(0);
    });
    process.stdout.on("error", () => process.exit(0));
}
if (process.argv.includes("--selftest")) {
    void selftest();
}
else {
    serve();
}
