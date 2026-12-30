import net from "node:net";
import tls from "node:tls";
import { simpleParser } from "mailparser";
import { AddonError, fail } from "../shared/errors.js";
import { requireSecret } from "../shared/secrets.js";
import { snippetOf, stripHtml } from "./format.js";
/**
 * Read-only POP3.
 *
 * POP3 has one maildrop, no folders, no flags and no server-side SEARCH. The only commands
 * this client can send are the read path: CAPA/STLS during setup, USER/PASS, STAT, LIST,
 * UIDL, TOP, RETR, NOOP and QUIT. The delete and reset commands are deliberately absent, so
 * closing a session leaves the maildrop untouched. Every command is a single line built from
 * validated numbers or a header-free constant; message content never becomes a command.
 */
export const POP3_FOLDER = "INBOX";
const CONNECT_TIMEOUT_MS = 15_000;
const SOCKET_TIMEOUT_MS = 45_000;
const MAX_LINE_BYTES = 10 * 1024 * 1024;
const SEARCH_TOP_LINES = 200;
const SEARCH_SCAN_CAP = 500;
const SEARCH_MAX_BYTES = 2 * 1024 * 1024;
const READ_MAX_BYTES = 25 * 1024 * 1024;
class Pop3ResponseError extends Error {
    command;
    response;
    constructor(command, response) {
        super(`POP3 ${command} failed`);
        this.command = command;
        this.response = response;
        this.name = "Pop3ResponseError";
    }
}
class Pop3AuthError extends Error {
    constructor() {
        super("POP3 login was rejected");
        this.name = "Pop3AuthError";
    }
}
class LineReader {
    socket;
    buffer = Buffer.alloc(0);
    waiters = [];
    failed = null;
    ended = false;
    detached = false;
    onData = (chunk) => {
        this.buffer =
            this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
        this.wake();
    };
    onError = (error) => {
        this.failed = error;
        this.wake();
    };
    onClose = () => {
        this.ended = true;
        this.wake();
    };
    constructor(socket) {
        this.socket = socket;
        socket.on("data", this.onData);
        socket.on("error", this.onError);
        socket.on("close", this.onClose);
    }
    wake() {
        const waiters = this.waiters;
        this.waiters = [];
        for (const waiter of waiters)
            waiter();
    }
    detach() {
        if (this.detached)
            return;
        this.detached = true;
        this.socket.off("data", this.onData);
        this.socket.off("error", this.onError);
        this.socket.off("close", this.onClose);
        this.socket.pause();
        this.wake();
    }
    async readLine(maxBytes = MAX_LINE_BYTES) {
        for (;;) {
            const end = this.buffer.indexOf("\r\n");
            const lf = this.buffer.indexOf(0x0a);
            // A few old servers terminate with bare LF; accept it, but prefer CRLF.
            const cut = end >= 0 ? end : lf;
            const skip = end >= 0 ? 2 : 1;
            if (cut >= 0) {
                const line = Buffer.from(this.buffer.subarray(0, cut));
                this.buffer = this.buffer.subarray(cut + skip);
                return line;
            }
            if (this.buffer.length > maxBytes) {
                throw new Error("POP3 response line is too long.");
            }
            if (this.failed)
                throw this.failed;
            if (this.ended)
                throw new Error("POP3 connection closed unexpectedly.");
            await new Promise((resolve) => this.waiters.push(resolve));
        }
    }
}
function assertNoCrlf(value, label) {
    if (/[\r\n]/.test(value)) {
        fail("invalid_config", `${label} contains a line break.`);
    }
}
function positiveInteger(value, label) {
    if (!Number.isInteger(value) || value <= 0) {
        fail("invalid_config", `${label} must be a positive integer.`);
    }
    return value;
}
function responseStatus(line, command) {
    const text = line.toString("utf8");
    if (!/^\+OK(?:\s|$)/i.test(text)) {
        throw new Pop3ResponseError(command, text);
    }
    return text;
}
function waitForEvent(emitter, event, timeoutMs, message) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            cleanup();
            emitter.destroy();
            reject(new Error(message));
        }, timeoutMs);
        const onEvent = () => {
            cleanup();
            resolve();
        };
        const onError = (error) => {
            cleanup();
            reject(error);
        };
        const cleanup = () => {
            clearTimeout(timer);
            emitter.off(event, onEvent);
            emitter.off("error", onError);
        };
        emitter.once(event, onEvent);
        emitter.once("error", onError);
    });
}
async function connectWire(host, port) {
    if (port === 110) {
        const plain = net.connect({ host, port });
        plain.setTimeout(SOCKET_TIMEOUT_MS, () => {
            plain.destroy(new Error("POP3 socket timed out."));
        });
        try {
            await waitForEvent(plain, "connect", CONNECT_TIMEOUT_MS, "POP3 connection timed out.");
            const plainReader = new LineReader(plain);
            const greeting = await plainReader.readLine();
            responseStatus(greeting, "greeting");
            plain.write("STLS\r\n");
            const reply = await plainReader.readLine();
            let accepted = true;
            try {
                responseStatus(reply, "STLS");
            }
            catch {
                accepted = false;
            }
            if (!accepted) {
                throw new AddonError("not_configured", "The POP3 server on port 110 refused STARTTLS; credentials are not sent in cleartext. Use port 995 or a server that supports STARTTLS.");
            }
            plainReader.detach();
            const secure = tls.connect({
                socket: plain,
                servername: net.isIP(host) ? undefined : host,
                minVersion: "TLSv1.2",
            });
            secure.setTimeout(SOCKET_TIMEOUT_MS, () => {
                secure.destroy(new Error("POP3 socket timed out."));
            });
            await waitForEvent(secure, "secureConnect", CONNECT_TIMEOUT_MS, "POP3 TLS handshake timed out.");
            return { socket: secure, reader: new LineReader(secure) };
        }
        catch (error) {
            plain.destroy();
            throw error;
        }
    }
    const secure = tls.connect({
        host,
        port,
        servername: net.isIP(host) ? undefined : host,
        minVersion: "TLSv1.2",
    });
    secure.setTimeout(SOCKET_TIMEOUT_MS, () => {
        secure.destroy(new Error("POP3 socket timed out."));
    });
    try {
        await waitForEvent(secure, "secureConnect", CONNECT_TIMEOUT_MS, "POP3 TLS connection timed out.");
        const reader = new LineReader(secure);
        const greeting = await reader.readLine();
        responseStatus(greeting, "greeting");
        return { socket: secure, reader };
    }
    catch (error) {
        secure.destroy();
        throw error;
    }
}
export function parsePop3Stat(response) {
    const match = /^\+OK\s+(\d+)\s+(\d+)/i.exec(response.trim());
    if (!match)
        throw new Error("POP3 STAT response is not in the expected format.");
    return { messages: Number(match[1]), size: Number(match[2]) };
}
export function parsePop3List(lines) {
    const entries = [];
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed)
            continue;
        const match = /^(\d+)\s+(\d+)$/.exec(trimmed);
        if (!match)
            continue;
        entries.push({ message: Number(match[1]), size: Number(match[2]) });
    }
    return entries.sort((a, b) => a.message - b.message);
}
export function parsePop3Uidl(lines) {
    const entries = new Map();
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed)
            continue;
        const match = /^(\d+)\s+(.+)$/.exec(trimmed);
        if (!match)
            continue;
        entries.set(Number(match[1]), match[2].trim());
    }
    return entries;
}
class Pop3Session {
    socket;
    reader;
    constructor(socket, reader) {
        this.socket = socket;
        this.reader = reader;
    }
    async command(command) {
        if (/[\r\n]/.test(command))
            throw new Error("POP3 command contains a line break.");
        this.socket.write(`${command}\r\n`);
        const line = await this.reader.readLine();
        return responseStatus(line, command.split(" ")[0] ?? "command");
    }
    async commandLines(command) {
        await this.command(command);
        const lines = [];
        for (;;) {
            const raw = await this.reader.readLine();
            if (raw.length === 1 && raw[0] === 0x2e)
                break;
            const unstuffed = raw[0] === 0x2e ? raw.subarray(1) : raw;
            lines.push(unstuffed.toString("utf8"));
        }
        return lines;
    }
    async commandData(command, maxBytes) {
        await this.command(command);
        const chunks = [];
        let total = 0;
        let truncated = false;
        for (;;) {
            const raw = await this.reader.readLine();
            if (raw.length === 1 && raw[0] === 0x2e)
                break;
            const unstuffed = raw[0] === 0x2e ? raw.subarray(1) : raw;
            if (total < maxBytes) {
                const remaining = maxBytes - total;
                if (unstuffed.length + 2 <= remaining) {
                    chunks.push(unstuffed, Buffer.from("\r\n"));
                    total += unstuffed.length + 2;
                }
                else {
                    const keep = Math.min(unstuffed.length, remaining);
                    if (keep > 0)
                        chunks.push(Buffer.from(unstuffed.subarray(0, keep)));
                    total += keep;
                    truncated = true;
                }
            }
            else {
                truncated = true;
            }
        }
        return { data: Buffer.concat(chunks), truncated };
    }
    async login(user, pass) {
        assertNoCrlf(user, "MAIL_POP3_USER");
        assertNoCrlf(pass, "MAIL_POP3_PASSWORD");
        try {
            await this.command(`USER ${user}`);
        }
        catch (error) {
            if (error instanceof Pop3ResponseError)
                throw new Pop3AuthError();
            throw error;
        }
        try {
            await this.command(`PASS ${pass}`);
        }
        catch (error) {
            if (error instanceof Pop3ResponseError)
                throw new Pop3AuthError();
            throw error;
        }
    }
    async stat() {
        const response = await this.command("STAT");
        return parsePop3Stat(response);
    }
    async list() {
        return parsePop3List(await this.commandLines("LIST"));
    }
    async uidl() {
        return parsePop3Uidl(await this.commandLines("UIDL"));
    }
    async top(message, lines) {
        positiveInteger(message, "message number");
        if (!Number.isInteger(lines) || lines < 0) {
            fail("invalid_config", "TOP line count must be a non-negative integer.");
        }
        return this.commandData(`TOP ${message} ${lines}`, SEARCH_MAX_BYTES);
    }
    async retr(message, maxBytes) {
        positiveInteger(message, "message number");
        return this.commandData(`RETR ${message}`, maxBytes);
    }
    async close() {
        try {
            this.socket.write("QUIT\r\n");
            await this.reader.readLine();
        }
        catch {
            // The session is over either way; QUIT is a courtesy, never a change to the maildrop.
        }
        finally {
            this.reader.detach();
            this.socket.destroy();
        }
    }
}
async function openPop3(secrets) {
    const host = requireSecret(secrets, "MAIL_POP3_HOST");
    const user = requireSecret(secrets, "MAIL_POP3_USER");
    const pass = requireSecret(secrets, "MAIL_POP3_PASSWORD");
    const port = Number(secrets.MAIL_POP3_PORT || 995);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        fail("invalid_config", "MAIL_POP3_PORT is not a valid port.");
    }
    assertNoCrlf(host, "MAIL_POP3_HOST");
    const wire = await connectWire(host, port);
    const session = new Pop3Session(wire.socket, wire.reader);
    try {
        await session.login(user, pass);
        return session;
    }
    catch (error) {
        await session.close();
        throw error;
    }
}
function pop3Failure(error) {
    if (error instanceof Pop3AuthError) {
        return "POP3 login was rejected. Check the mailbox login and app password.";
    }
    if (error instanceof Pop3ResponseError) {
        return `POP3 server refused the ${error.command} request.`;
    }
    const candidate = error;
    if (candidate.code)
        return `POP3 request failed (${candidate.code}).`;
    if (candidate.message === "POP3 response line is too long.") {
        return "POP3 server sent an oversized response line.";
    }
    return "POP3 request failed.";
}
export async function withPop3(secrets, run) {
    let session = null;
    try {
        session = await openPop3(secrets);
        return await run(session);
    }
    catch (error) {
        if (error instanceof AddonError)
            throw error;
        throw new AddonError("upstream_error", pop3Failure(error));
    }
    finally {
        if (session)
            await session.close();
    }
}
function requirePop3Folder(folder) {
    if (folder.trim().toUpperCase() !== POP3_FOLDER) {
        fail("invalid_config", `POP3 mailboxes have only the ${POP3_FOLDER} maildrop; "${folder}" is not a folder on this server.`);
    }
    return POP3_FOLDER;
}
function addressText(value) {
    if (!value)
        return "";
    const objects = Array.isArray(value) ? value : [value];
    const formatted = [];
    for (const object of objects) {
        for (const entry of object.value ?? []) {
            const address = entry.address ?? "";
            if (entry.group) {
                const nested = entry.group
                    .map((member) => member.address
                    ? member.name
                        ? `${member.name} <${member.address}>`
                        : member.address
                    : "")
                    .filter(Boolean)
                    .join(", ");
                if (nested)
                    formatted.push(`${entry.name}: ${nested};`);
                continue;
            }
            if (!address)
                continue;
            formatted.push(entry.name ? `${entry.name} <${address}>` : address);
        }
    }
    return formatted.join(", ");
}
function dateOf(parsed) {
    if (!parsed.date)
        return null;
    return Number.isNaN(parsed.date.getTime()) ? null : parsed.date;
}
function messageIdOf(parsed, fallback) {
    const raw = parsed.messageId ?? "";
    const trimmed = raw.replace(/^<|>$/g, "").trim();
    return trimmed || fallback;
}
function textOf(parsed) {
    if (parsed.text)
        return parsed.text;
    if (parsed.html)
        return stripHtml(String(parsed.html));
    return "";
}
async function parseMessage(source) {
    try {
        return await simpleParser(source, {
            skipHtmlToText: true,
            skipTextToHtml: true,
            skipImageLinks: true,
        });
    }
    catch {
        fail("upstream_error", "The POP3 message could not be parsed.");
    }
}
function attachmentList(parsed) {
    return parsed.attachments.map((attachment, index) => ({
        part: String(index + 1),
        filename: attachment.filename || `attachment-${index + 1}`,
        mime: attachment.contentType || "application/octet-stream",
        size: attachment.size ?? attachment.content?.length ?? 0,
        inline: attachment.contentDisposition === "inline" || attachment.related === true,
    }));
}
export async function listPop3Folders(secrets) {
    return withPop3(secrets, async (session) => {
        const stat = await session.stat();
        return [
            {
                path: POP3_FOLDER,
                name: POP3_FOLDER,
                delimiter: "/",
                messages: stat.messages,
            },
        ];
    });
}
export async function searchPop3Messages(secrets, folder, query, since, limit) {
    const target = requirePop3Folder(folder);
    return withPop3(secrets, async (session) => {
        const stat = await session.stat();
        if (stat.messages === 0)
            return [];
        let uidls = new Map();
        try {
            uidls = await session.uidl();
        }
        catch (error) {
            if (!(error instanceof Pop3ResponseError))
                throw error;
        }
        const sizes = new Map();
        try {
            for (const entry of await session.list())
                sizes.set(entry.message, entry.size);
        }
        catch (error) {
            if (!(error instanceof Pop3ResponseError))
                throw error;
        }
        const window = Math.min(stat.messages, Math.min(SEARCH_SCAN_CAP, Math.max(limit * 8, 100)));
        const first = stat.messages - window + 1;
        let topSupported = true;
        const matched = [];
        const needle = query?.trim().toLowerCase();
        for (let message = stat.messages; message >= first; message -= 1) {
            let source = null;
            if (topSupported) {
                try {
                    const result = await session.top(message, SEARCH_TOP_LINES);
                    source = result.data;
                }
                catch (error) {
                    if (!(error instanceof Pop3ResponseError))
                        throw error;
                    if (error.command === "TOP")
                        topSupported = false;
                    else
                        continue;
                }
            }
            if (!source) {
                try {
                    const result = await session.retr(message, SEARCH_MAX_BYTES);
                    source = result.data;
                }
                catch (error) {
                    if (error instanceof Pop3ResponseError)
                        continue;
                    throw error;
                }
            }
            let parsed;
            try {
                parsed = await parseMessage(source);
            }
            catch {
                continue;
            }
            const date = dateOf(parsed);
            if (date && date.getTime() < since.getTime())
                continue;
            const from = addressText(parsed.from);
            const to = addressText(parsed.to);
            const cc = addressText(parsed.cc);
            const subject = parsed.subject ?? "";
            const text = textOf(parsed);
            if (needle) {
                const haystack = `${from}\n${to}\n${cc}\n${subject}\n${text}`.toLowerCase();
                if (!haystack.includes(needle))
                    continue;
            }
            const fallbackId = `pop3:${uidls.get(message) ?? message}`;
            matched.push({
                uid: message,
                messageId: messageIdOf(parsed, fallbackId),
                folder: target,
                from,
                to,
                subject,
                date: (date ?? new Date(0)).toISOString(),
                snippet: snippetOf(text),
                labels: [],
                unread: false,
                size: sizes.get(message) ?? source.length,
            });
        }
        return matched
            .sort((a, b) => b.date.localeCompare(a.date))
            .slice(0, limit);
    });
}
export async function readPop3Message(secrets, folder, uid, profile) {
    const target = requirePop3Folder(folder);
    positiveInteger(uid, "uid");
    return withPop3(secrets, async (session) => {
        const stat = await session.stat();
        if (uid > stat.messages) {
            fail("upstream_error", `No message with uid ${uid} in "${target}".`);
        }
        let uidl;
        try {
            uidl = (await session.uidl()).get(uid);
        }
        catch (error) {
            if (!(error instanceof Pop3ResponseError))
                throw error;
        }
        const result = await session.retr(uid, READ_MAX_BYTES);
        if (result.truncated) {
            fail("too_large", `Message ${uid} is larger than ${Math.floor(READ_MAX_BYTES / (1024 * 1024))} MB; POP3 must download the whole message to read it.`);
        }
        const parsed = await parseMessage(result.data);
        const date = dateOf(parsed);
        const rawText = textOf(parsed);
        const text = rawText.length > 20_000 ? rawText.slice(0, 20_000) : rawText;
        const bodyTruncated = rawText.length > 20_000;
        return {
            uid,
            messageId: messageIdOf(parsed, `pop3:${uidl ?? uid}`),
            folder: target,
            from: addressText(parsed.from),
            to: addressText(parsed.to),
            cc: addressText(parsed.cc),
            subject: parsed.subject ?? "",
            date: (date ?? new Date(0)).toISOString(),
            snippet: snippetOf(rawText),
            labels: [],
            unread: false,
            size: result.data.length,
            text: profile.body === "none" ? "" : text,
            bodyTruncated,
            attachments: attachmentList(parsed),
        };
    });
}
export async function downloadPop3Parts(secrets, folder, uid, parts, maxBytesPerPart) {
    const target = requirePop3Folder(folder);
    positiveInteger(uid, "uid");
    return withPop3(secrets, async (session) => {
        const stat = await session.stat();
        if (uid > stat.messages) {
            fail("upstream_error", `No message with uid ${uid} in "${target}".`);
        }
        const result = await session.retr(uid, READ_MAX_BYTES);
        if (result.truncated) {
            fail("too_large", `Message ${uid} is larger than ${Math.floor(READ_MAX_BYTES / (1024 * 1024))} MB; POP3 must download the whole message to read it.`);
        }
        const parsed = await parseMessage(result.data);
        const downloaded = [];
        for (const part of parts) {
            const index = Number(part.part) - 1;
            if (!Number.isInteger(index) || index < 0 || index >= parsed.attachments.length) {
                continue;
            }
            const attachment = parsed.attachments[index];
            const buffer = Buffer.isBuffer(attachment.content)
                ? attachment.content
                : Buffer.from(attachment.content ?? "");
            if (buffer.length > maxBytesPerPart) {
                downloaded.push({
                    info: part,
                    buffer: buffer.subarray(0, maxBytesPerPart),
                    truncated: true,
                });
            }
            else {
                downloaded.push({ info: part, buffer, truncated: false });
            }
        }
        return downloaded;
    });
}
