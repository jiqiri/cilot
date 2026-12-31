import assert from "node:assert/strict";
import tls from "node:tls";
import net from "node:net";
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { simpleParser } from "mailparser";
import {
  parseMailbox,
  resolveSmtpSettings,
  sendSmtpMail,
  validateOutgoing,
} from "../dist/mail/smtp.js";
import { takeSendBudget } from "../dist/shared/rate-limit.js";

/**
 * SMTP is exercised against local TLS servers speaking the protocol, like the POP3 tests.
 * The self-signed certificate is trusted only for this test process via the environment.
 */

const CERT = `-----BEGIN CERTIFICATE-----
MIIDCTCCAfGgAwIBAgIUEVweY0prWr+nZPcxbRSpixJW7CUwDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIzMDE2NDIxOVoXDTM2MTIy
NzE2NDIxOVowFDESMBAGA1UEAwwJbG9jYWxob3N0MIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEAryHCvlNM0gqgL0SmYX9q8xuG2BvJsr7BqHdJmZiLmwiM
aMXwLvHBnqdc6LINIAgGn/R0GE+U2Exk69idP/zdTBjnqN+dzopddn/n0yyUUVYk
s+7RWmbYHcx/O4M0UsHBlwdYTPaPU0xrRUWkkT2u+XPBH9W/3O1bmX9s63ZZnxdz
XfRLI04W9qrqXhhAX6EZ/K2mQ317k1BqK+defIUsoU5E1h3P+t6gxqBnYtKmBH/F
dmTtyb95bMVAVfkgKtpRaix6vHJbAsK3cR6BjPKhuHnNibnwYr4GF6zR9wcqghCH
MRjH/o2LifALrjJUG0yGK4xRzcGhX56db+ygdUHUmwIDAQABo1MwUTAdBgNVHQ4E
FgQU5c1FAZT8Z3ZQPiREbWdERbHpMIYwHwYDVR0jBBgwFoAU5c1FAZT8Z3ZQPiRE
bWdERbHpMIYwDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEAG2SQ
52gVJ6cklPtIpXz48n8FZpKo4qBzZU6YpBcId3GLRLPKhX5Caj7SSUISifscw+PE
C6TPu1fml1LGnJKtvqJK4LCf8MDKnAj3G3TlzNWwrcjU1urLSC6zXvACEKHdYJwU
dsQ7XKFAjf/66C3YQn3Zzvd/H5YuJVK2tZr8862iUWqTM69G6BFrVl6HrfBz3ERx
ulCTRPDX6v8LBsaZ7diX2ErDhwc9IdKYRtqTKW0KEhllezDHWZb7MzYU8M3tAAcz
gyo1ODFNYS8MaUXUQU9STWu6pIAz49emEIOY7SSyqHN/jzXJ08SOMGyzkx7zsLra
2ronbGJtt9p/kPdyfw==
-----END CERTIFICATE-----`;

const KEY = `-----BEGIN PRIVATE KEY-----
MIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIBAQCvIcK+U0zSCqAv
RKZhf2rzG4bYG8myvsGod0mZmIubCIxoxfAu8cGep1zosg0gCAaf9HQYT5TYTGTr
2J0//N1MGOeo353Oil12f+fTLJRRViSz7tFaZtgdzH87gzRSwcGXB1hM9o9TTGtF
RaSRPa75c8Ef1b/c7VuZf2zrdlmfF3Nd9EsjThb2qupeGEBfoRn8raZDfXuTUGor
5158hSyhTkTWHc/63qDGoGdi0qYEf8V2ZO3Jv3lsxUBV+SAq2lFqLHq8clsCwrdx
HoGM8qG4ec2JufBivgYXrNH3ByqCEIcxGMf+jYuJ8AuuMlQbTIYrjFHNwaFfnp1v
7KB1QdSbAgMBAAECggEARw7ctFqaHdMf4W3qUD7hxxgRI1hLA1Jwwwj7fO2vH01d
oxlE9dczp0ri4Kt1tdxry7Tk8gRAMW71t9fhHdhcdgbY3+UzY10yxOTqy/0XhNT9
+V/Z4+M8pwKVUTFQJo/lG4Foa3nS94pXL/ks551uhFpaLq+MtHg+JU7Vg8g2Xtz5
9eWxc6RuFDKMuv0maBoUCXi1CeUluB7Mi4gHtw1HFvGnRQ1eAkrTof10Gwed3c9A
wNekb12k0Uqj9bjb0MsiWnvBk4obMXQfNM3p5817fk1FGwwd6Sy0/+VGJncCeQV6
ZBMuB920HatQLUmRhGfuE093INWncCwD/LsSjw1duQKBgQDeF6tV3SMXAn/PeAI1
uHK74gMFzCC2ClXhPCw70+e520mWIdzZl9o8jSWQnu2jklGk9kx6rEGFAA9Y5RCe
XVbDe+XQlGJytC1skRiG2Ep0gYt6of+41k/tCiwAA2yXbF/aGi457A09GkucniRn
Rh13fKu60PJGJwEdWN5HLFnNDQKBgQDJ3qtk4V7/6MN6McSBCan2NeKpmz3aNkPv
0gZykImEt3lQuZ6iuopqAybtImsSKc98KUDX3XDSRH4rSnfVV6Wpn2OEZTLbcIG+
H9nv6BUT9tWlJfdDoz2pQSknQIs1v2G38Z1QYUZDcp9mdbFDmqBMgeckS175Wf0g
gLwKw2BORwKBgQCTk27KU3MpqwN6vOfbAoFaz0fq5kUmMZ/3VqCd8KUeHtS66i1y
eTEO40t+2dxWwLd3wiH3sdanpe6Mx0lPsf4hT4baHn98cLVuWsvNbpOq7xnblyHx
lJbvj77FE4Fo7R6UMqlc27nATGTJ4VuXNEQITdNfA9C5RNm8wnyRFqtlUQKBgQCl
WoFmBr08Pbsw8mcVk4bmqEjbyM+nWF/Zp12kpgQe8/KpTwJEJSyPnbla8KBnplvQ
RjJZH4f0lCoM59i0pjCKeoaXwhUgbk24IHrx6lapnbxupGSfwK0XYMqG3nWpNvSi
KYVEfAmD4fXzhWAIEjZPtPBSaHKJKU8QOqLM5jCSrQKBgQC2h5jsJG3Hko2ccWQC
daPEiV6LpieEz7xN0Mq5rPp8Ai3T327rbLGERoecbKvPvI0iXynCuGy3pSM4FY5o
e1LrGV7H/XnMsgcxuRzZxL4xvQu1HVdFbF9BXNp9OSAT+Cl7/UHMbTuPVbL6pAXv
0hbzkiHvEhFafjbgGZpFAvOVeg==
-----END PRIVATE KEY-----`;

const USER = "me@example.com";
const PASS = "app-pass";

function startSmtpServer({ implicitTls = false, offerStarttls = true } = {}) {
  const state = {
    messages: [],
    commands: [],
    starttlsUsed: false,
    authMethods: [],
  };
  const sockets = new Set();

  const handleConnection = (rawSocket, alreadyTls) => {
    sockets.add(rawSocket);
    rawSocket.on("close", () => sockets.delete(rawSocket));
    let socket = rawSocket;
    let secured = alreadyTls;
    let buffer = "";
    let dataMode = false;
    let dataLines = [];
    let mailFrom = "";
    let rcptTo = [];
    let authenticated = false;
    let authStep = null;
    let authUser = "";

    const reply = (line) => socket.write(`${line}\r\n`);

    const handleAuthLine = (line) => {
      if (authStep === "username") {
        authUser = Buffer.from(line, "base64").toString("utf8");
        authStep = "password";
        reply("334 UGFzc3dvcmQ6");
        return;
      }
      const password = Buffer.from(line, "base64").toString("utf8");
      authStep = null;
      if (authUser === USER && password === PASS) {
        authenticated = true;
        reply("235 2.7.0 authentication successful");
      } else {
        reply("535 5.7.8 authentication credentials invalid");
      }
    };

    const handleCommand = (line) => {
      state.commands.push(line.startsWith("AUTH PLAIN ") ? "AUTH PLAIN ***" : line);
      const upper = line.toUpperCase();
      if (upper.startsWith("EHLO") || upper.startsWith("HELO")) {
        const lines = ["250-localhost"];
        if (offerStarttls && !secured) lines.push("250-STARTTLS");
        lines.push("250 AUTH PLAIN LOGIN");
        socket.write(`${lines.join("\r\n")}\r\n`);
        return;
      }
      if (upper === "STARTTLS") {
        if (!offerStarttls || secured) {
          reply("454 TLS not available");
          return;
        }
        state.starttlsUsed = true;
        reply("220 2.0.0 ready to start TLS");
        socket.removeListener("data", onData);
        const secure = new tls.TLSSocket(socket, { isServer: true, key: KEY, cert: CERT });
        socket = secure;
        secured = true;
        attach(secure);
        secure.resume();
        return;
      }
      if (upper.startsWith("AUTH PLAIN")) {
        state.authMethods.push("PLAIN");
        const token = line.split(" ")[2] ?? "";
        const decoded = token ? Buffer.from(token, "base64").toString("utf8") : "";
        const parts = decoded.split("\0");
        if (parts[1] === USER && parts[2] === PASS) {
          authenticated = true;
          reply("235 2.7.0 authentication successful");
        } else {
          reply("535 5.7.8 authentication credentials invalid");
        }
        return;
      }
      if (upper === "AUTH LOGIN") {
        state.authMethods.push("LOGIN");
        authStep = "username";
        reply("334 VXNlcm5hbWU6");
        return;
      }
      if (upper.startsWith("AUTH CRAM-MD5")) {
        state.authMethods.push("CRAM-MD5");
        reply("504 5.7.4 unrecognized authentication type");
        return;
      }
      if (upper.startsWith("MAIL FROM:")) {
        if (!authenticated) {
          reply("530 5.7.0 authentication required");
          return;
        }
        mailFrom = line.slice(10).trim();
        rcptTo = [];
        reply("250 2.1.0 sender ok");
        return;
      }
      if (upper.startsWith("RCPT TO:")) {
        if (!authenticated) {
          reply("530 5.7.0 authentication required");
          return;
        }
        rcptTo.push(line.slice(8).trim());
        reply("250 2.1.5 recipient ok");
        return;
      }
      if (upper === "DATA") {
        if (!authenticated) {
          reply("530 5.7.0 authentication required");
          return;
        }
        dataMode = true;
        dataLines = [];
        reply("354 end data with <CR><LF>.<CR><LF>");
        return;
      }
      if (upper === "QUIT") {
        reply("221 2.0.0 bye");
        socket.end();
        return;
      }
      if (upper === "NOOP") {
        reply("250 2.0.0 ok");
        return;
      }
      if (upper === "RSET") {
        mailFrom = "";
        rcptTo = [];
        reply("250 2.0.0 ok");
        return;
      }
      reply("502 5.5.2 command not implemented");
    };

    const processBuffer = () => {
      for (;;) {
        const index = buffer.indexOf("\r\n");
        if (index < 0) return;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (dataMode) {
          if (line === ".") {
            dataMode = false;
            state.messages.push({
              from: mailFrom,
              to: rcptTo,
              data: dataLines.join("\r\n"),
            });
            dataLines = [];
            mailFrom = "";
            rcptTo = [];
            reply("250 2.0.0 queued");
          } else {
            dataLines.push(line.startsWith("..") ? line.slice(1) : line);
          }
          continue;
        }
        if (authStep) {
          handleAuthLine(line);
          continue;
        }
        handleCommand(line);
      }
    };

    const onData = (chunk) => {
      buffer += chunk.toString("utf8");
      processBuffer();
    };

    const attach = (stream) => {
      stream.on("data", onData);
      stream.on("error", () => {});
    };

    attach(rawSocket);
    reply("220 localhost ESMTP");
  };

  const server = implicitTls
    ? tls.createServer({ key: KEY, cert: CERT }, (socket) => handleConnection(socket, true))
    : net.createServer((socket) => handleConnection(socket, false));

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        port: address.port,
        state,
        close: () =>
          new Promise((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

let workspace = "";
let counter = 0;

function secretsFor(instance, overrides = {}) {
  return {
    MAIL_SMTP_HOST: "127.0.0.1",
    MAIL_SMTP_PORT: String(instance.port),
    MAIL_SMTP_USER: USER,
    MAIL_SMTP_PASSWORD: PASS,
    ...overrides,
  };
}

function profileFor(overrides = {}) {
  return {
    allowSend: true,
    smtpSecurity: "starttls",
    smtpAuth: "auto",
    sendMaxRecipients: 5,
    sendHourlyLimit: 10,
    sendAttachmentMaxMB: 10,
    ...overrides,
  };
}

function accountId() {
  counter += 1;
  return `smtp-test-${process.pid}-${counter}`;
}

let previousTlsSetting;

beforeEach(() => {
  previousTlsSetting = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  workspace = mkdtempSync(path.join(os.tmpdir(), "cilot-addon-smtp-"));
});

afterEach(() => {
  if (previousTlsSetting === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTlsSetting;
  rmSync(workspace, { recursive: true, force: true });
});

describe("mail/smtp validation", () => {
  it("parses one mailbox, with an optional display name", () => {
    assert.deepEqual(parseMailbox("me@example.com"), { address: "me@example.com" });
    assert.deepEqual(parseMailbox('Me <me@example.com>'), {
      name: "Me",
      address: "me@example.com",
    });
    for (const bad of [
      "not-an-address",
      "a@example.com, b@example.com",
      "a@example.com\r\nBcc: x@example.com",
      "a@localhost",
    ]) {
      assert.throws(() => parseMailbox(bad), (error) => error.code === "invalid_config");
    }
  });

  it("resolves defaults from profile and rejects invalid ports", () => {
    const starttls = resolveSmtpSettings(
      { MAIL_SMTP_HOST: "smtp.example.com", MAIL_SMTP_USER: USER, MAIL_SMTP_PASSWORD: PASS },
      { smtpSecurity: "starttls" },
    );
    assert.equal(starttls.port, 587);
    assert.equal(starttls.security, "starttls");
    assert.equal(starttls.from.address, USER);

    const implicit = resolveSmtpSettings(
      {
        MAIL_SMTP_HOST: "smtp.example.com",
        MAIL_SMTP_USER: USER,
        MAIL_SMTP_PASSWORD: PASS,
        MAIL_SMTP_FROM: "Sender <sender@example.com>",
      },
      { smtpSecurity: "tls", smtpAuth: "login" },
    );
    assert.equal(implicit.port, 465);
    assert.equal(implicit.authMethod, "LOGIN");
    assert.equal(implicit.from.address, "sender@example.com");

    assert.throws(
      () =>
        resolveSmtpSettings(
          {
            MAIL_SMTP_HOST: "smtp.example.com",
            MAIL_SMTP_PORT: "99999",
            MAIL_SMTP_USER: USER,
            MAIL_SMTP_PASSWORD: PASS,
          },
          {},
        ),
      (error) => error.code === "invalid_config",
    );
  });

  it("bounds recipients, subject and body before talking to the network", async () => {
    const profile = profileFor({ sendMaxRecipients: 2 });
    await assert.rejects(
      () =>
        validateOutgoing(
          profile,
          { to: ["a@example.com", "b@example.com"], cc: ["c@example.com"], subject: "Hi", text: "Body" },
          workspace,
        ),
      (error) => error.code === "invalid_config" && /at most 2/.test(error.message),
    );
    await assert.rejects(
      () =>
        validateOutgoing(profile, { to: ["a@example.com"], subject: "Bad\nHeader", text: "Body" }, workspace),
      (error) => error.code === "invalid_config",
    );
    await assert.rejects(
      () =>
        validateOutgoing(
          profile,
          { to: ["a@example.com"], subject: "Hi", text: "x".repeat(20_001) },
          workspace,
        ),
      (error) => error.code === "too_large",
    );
  });

  it("resolves attachments only inside the workspace and enforces their limits", async () => {
    writeFileSync(path.join(workspace, "note.txt"), "hello attachment");
    const resolved = await validateOutgoing(
      profileFor({ sendAttachmentMaxMB: 1 }),
      {
        to: ["a@example.com"],
        subject: "With file",
        text: "Body",
        attachments: ["note.txt"],
      },
      workspace,
    );
    assert.equal(resolved.attachments.length, 1);
    assert.equal(resolved.attachments[0].filename, "note.txt");
    assert.equal(resolved.attachments[0].content.toString("utf8"), "hello attachment");

    const outside = mkdtempSync(path.join(os.tmpdir(), "cilot-addon-outside-"));
    try {
      writeFileSync(path.join(outside, "secret.txt"), "secret");
      await assert.rejects(
        () =>
          validateOutgoing(
            profileFor(),
            { to: ["a@example.com"], subject: "Hi", text: "Body", attachments: ["../secret.txt"] },
            workspace,
          ),
        (error) => error.code === "not_granted",
      );
      await assert.rejects(
        () =>
          validateOutgoing(
            profileFor(),
            { to: ["a@example.com"], subject: "Hi", text: "Body", attachments: ["missing.txt"] },
            workspace,
          ),
        (error) => error.code === "invalid_config",
      );
      symlinkSync(path.join(outside, "secret.txt"), path.join(workspace, "link.txt"));
      await assert.rejects(
        () =>
          validateOutgoing(
            profileFor(),
            { to: ["a@example.com"], subject: "Hi", text: "Body", attachments: ["link.txt"] },
            workspace,
          ),
        (error) => error.code === "not_granted",
      );
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }

    writeFileSync(path.join(workspace, "big.bin"), Buffer.alloc(1024 * 1024 + 1));
    await assert.rejects(
      () =>
        validateOutgoing(
          profileFor({ sendAttachmentMaxMB: 1 }),
          { to: ["a@example.com"], subject: "Hi", text: "Body", attachments: ["big.bin"] },
          workspace,
        ),
      (error) => error.code === "too_large",
    );
  });
});

describe("mail/smtp sending", () => {
  it("requires allowSend before doing any work", async () => {
    await assert.rejects(
      () =>
        sendSmtpMail(
          accountId(),
          {
            MAIL_SMTP_HOST: "127.0.0.1",
            MAIL_SMTP_PORT: "1",
            MAIL_SMTP_USER: USER,
            MAIL_SMTP_PASSWORD: PASS,
          },
          profileFor({ allowSend: false }),
          { to: ["a@example.com"], subject: "Hi", text: "Body" },
          workspace,
        ),
      (error) => error.code === "not_configured",
    );
  });

  it("sends with mandatory STARTTLS, plain text and an attachment", async () => {
    const server = await startSmtpServer({ offerStarttls: true });
    try {
      writeFileSync(path.join(workspace, "report.txt"), "attached report");
      const result = await sendSmtpMail(
        accountId(),
        secretsFor(server),
        profileFor(),
        {
          to: ["alice@example.com"],
          cc: ["bob@example.com"],
          bcc: ["hidden@example.com"],
          subject: "Status report",
          text: "The report is attached.",
          attachments: ["report.txt"],
        },
        workspace,
      );
      assert.equal(result.accepted.length, 3);
      assert.deepEqual(result.rejected, []);
      assert.ok(result.messageId);
      assert.equal(server.state.starttlsUsed, true);
      assert.equal(server.state.messages.length, 1);
      assert.equal(server.state.commands.includes("STARTTLS"), true);

      const message = server.state.messages[0];
      assert.equal(message.to.length, 3);
      const parsed = await simpleParser(Buffer.from(message.data));
      assert.equal(parsed.subject, "Status report");
      assert.equal(parsed.text.trim(), "The report is attached.");
      assert.equal(parsed.to.text, "alice@example.com");
      assert.equal(parsed.cc?.text, "bob@example.com");
      assert.equal(parsed.attachments.length, 1);
      assert.equal(parsed.attachments[0].filename, "report.txt");
      assert.equal(parsed.attachments[0].content.toString("utf8"), "attached report");
    } finally {
      await server.close();
    }
  });

  it("sends with implicit TLS and an explicit AUTH LOGIN method", async () => {
    const server = await startSmtpServer({ implicitTls: true });
    try {
      const result = await sendSmtpMail(
        accountId(),
        secretsFor(server),
        profileFor({ smtpSecurity: "tls", smtpAuth: "login" }),
        { to: ["alice@example.com"], subject: "TLS", text: "Body" },
        workspace,
      );
      assert.equal(result.accepted.length, 1);
      assert.equal(server.state.starttlsUsed, false);
      assert.equal(server.state.authMethods.includes("LOGIN"), true);
      assert.equal(server.state.messages.length, 1);
    } finally {
      await server.close();
    }
  });

  it("refuses a server that does not offer STARTTLS", async () => {
    const server = await startSmtpServer({ offerStarttls: false });
    try {
      await assert.rejects(
        () =>
          sendSmtpMail(
            accountId(),
            secretsFor(server),
            profileFor(),
            { to: ["alice@example.com"], subject: "Hi", text: "Body" },
            workspace,
          ),
        (error) => error.code === "upstream_error" && /TLS|STARTTLS/i.test(error.message),
      );
      assert.equal(server.state.messages.length, 0);
      assert.equal(server.state.authMethods.length, 0);
    } finally {
      await server.close();
    }
  });

  it("verifies the server certificate by default", async () => {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "1";
    const server = await startSmtpServer({ implicitTls: true });
    try {
      await assert.rejects(
        () =>
          sendSmtpMail(
            accountId(),
            secretsFor(server),
            profileFor({ smtpSecurity: "tls" }),
            { to: ["alice@example.com"], subject: "Hi", text: "Body" },
            workspace,
          ),
        (error) =>
          error.code === "upstream_error" &&
          /TLS|certificate/i.test(error.message) &&
          !/PASS|app-pass|wrong-secret/.test(error.message),
      );
      assert.equal(server.state.messages.length, 0);
    } finally {
      await server.close();
    }
  });

  it("maps rejected login credentials without leaking them", async () => {
    const server = await startSmtpServer({ offerStarttls: true });
    try {
      await assert.rejects(
        () =>
          sendSmtpMail(
            accountId(),
            secretsFor(server, { MAIL_SMTP_PASSWORD: "wrong-secret" }),
            profileFor(),
            { to: ["alice@example.com"], subject: "Hi", text: "Body" },
            workspace,
          ),
        (error) => {
          assert.equal(error.code, "upstream_error");
          assert.match(error.message, /login was rejected/i);
          assert.doesNotMatch(error.message, /wrong-secret/);
          return true;
        },
      );
    } finally {
      await server.close();
    }
  });
});

describe("mail/smtp send budget", () => {
  it("limits sends per account within the hourly window", () => {
    const account = accountId();
    const start = 1_000_000;
    assert.equal(takeSendBudget(account, 2, start), true);
    assert.equal(takeSendBudget(account, 2, start + 1_000), true);
    assert.equal(takeSendBudget(account, 2, start + 2_000), false);
    assert.equal(takeSendBudget(account, 2, start + 60 * 60_000 + 1), true);
  });
});
