import assert from "node:assert/strict";
import tls from "node:tls";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  POP3_FOLDER,
  downloadPop3Parts,
  listPop3Folders,
  parsePop3List,
  parsePop3Stat,
  parsePop3Uidl,
  readPop3Message,
  searchPop3Messages,
} from "../dist/mail/pop3.js";

/**
 * POP3 is exercised against a local TLS server that speaks the wire protocol.
 *
 * The test certificate is self-signed, so this file turns certificate verification off for
 * its own process only while the client connects to 127.0.0.1. The production default remains
 * verified TLS (`rejectUnauthorized` is never disabled in src/).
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

function dotStuff(text) {
  return text
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n");
}

function topOf(message, lines) {
  const parts = message.split("\r\n\r\n");
  const headers = parts[0] ?? "";
  const body = parts.slice(1).join("\r\n\r\n").split("\r\n").slice(0, lines).join("\r\n");
  return `${headers}\r\n\r\n${body}`;
}

const MESSAGES = [
  [
    "From: Alice Example <alice@example.com>",
    "To: Me <me@example.com>",
    "Subject: First invoice",
    "Date: Mon, 01 Dec 2025 10:00:00 +0000",
    "Message-ID: <first@example.com>",
    "Content-Type: text/plain; charset=utf-8",
    "",
    ".leading dot must stay after unstuffing",
    "Body one.",
  ].join("\r\n"),
  [
    "From: Bob <bob@example.com>",
    "To: Me <me@example.com>",
    "Cc: Carol <carol@example.com>",
    "Subject: Report with attachment",
    "Date: Tue, 02 Dec 2025 11:30:00 +0000",
    "Message-ID: <second@example.com>",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="b1"',
    "",
    "--b1",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Report body for search.",
    "--b1",
    'Content-Type: application/pdf; name="report.pdf"',
    "Content-Disposition: attachment; filename=\"report.pdf\"",
    "Content-Transfer-Encoding: base64",
    "",
    "aGVsbG8gUERG",
    "--b1--",
  ].join("\r\n"),
];

function startServer(options = {}) {
  const commands = [];
  const server = tls.createServer({ key: KEY, cert: CERT }, (socket) => {
    socket.write("+OK fake POP3 ready\r\n");
    let buffer = "";
    let user = "";
    let authed = false;
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        const index = buffer.indexOf("\r\n");
        if (index < 0) break;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        handle(line);
      }
    });
    function send(text) {
      socket.write(text);
    }
    function handle(line) {
      const [command, ...rest] = line.split(" ");
      commands.push(line.startsWith("PASS ") ? "PASS ***" : line);
      if (command === "USER") {
        user = rest.join(" ");
        send("+OK user\r\n");
        return;
      }
      if (command === "PASS") {
        if (user !== "me@example.com" || rest.join(" ") !== "app-pass") {
          send("-ERR login rejected\r\n");
          return;
        }
        authed = true;
        send("+OK logged in\r\n");
        return;
      }
      if (!authed) {
        send("-ERR not authenticated\r\n");
        return;
      }
      switch (command) {
        case "STAT":
          send(`+OK ${MESSAGES.length} ${MESSAGES.reduce((sum, m) => sum + m.length, 0)}\r\n`);
          break;
        case "LIST":
          send(
            "+OK\r\n" +
              MESSAGES.map((m, index) => `${index + 1} ${m.length}\r\n`).join("") +
              ".\r\n",
          );
          break;
        case "UIDL":
          send(
            "+OK\r\n" +
              MESSAGES.map((_m, index) => `${index + 1} uidl-${index + 1}\r\n`).join("") +
              ".\r\n",
          );
          break;
        case "TOP": {
          if (options.topSupported === false) {
            send("-ERR TOP not supported\r\n");
            break;
          }
          const number = Number(rest[0]);
          const lines = Number(rest[1]);
          const message = MESSAGES[number - 1];
          if (message === undefined) {
            send("-ERR no such message\r\n");
            break;
          }
          send(`+OK\r\n${dotStuff(topOf(message, lines))}\r\n.\r\n`);
          break;
        }
        case "RETR": {
          const number = Number(rest[0]);
          const message = MESSAGES[number - 1];
          if (message === undefined) {
            send("-ERR no such message\r\n");
            break;
          }
          send(`+OK\r\n${dotStuff(message)}\r\n.\r\n`);
          break;
        }
        case "QUIT":
          send("+OK bye\r\n");
          socket.end();
          break;
        default:
          send(`-ERR unknown command ${command}\r\n`);
      }
    }
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        port: address.port,
        commands,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

let previousTlsSetting;
let server;

beforeEach(async () => {
  previousTlsSetting = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  server = await startServer();
});

afterEach(async () => {
  if (previousTlsSetting === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previousTlsSetting;
  await server.close();
});

function secretsFor(instance = server) {
  return {
    MAIL_POP3_HOST: "127.0.0.1",
    MAIL_POP3_PORT: String(instance.port),
    MAIL_POP3_USER: "me@example.com",
    MAIL_POP3_PASSWORD: "app-pass",
  };
}

describe("mail/pop3", () => {
  it("parses STAT, LIST and UIDL responses", () => {
    assert.deepEqual(parsePop3Stat("+OK 12 3456"), { messages: 12, size: 3456 });
    assert.throws(() => parsePop3Stat("+OK no numbers"));
    assert.deepEqual(parsePop3List(["1 120", "2 340", ""]), [
      { message: 1, size: 120 },
      { message: 2, size: 340 },
    ]);
    assert.deepEqual([...parsePop3Uidl(["1 abc-1", "2 abc-2"])], [
      [1, "abc-1"],
      [2, "abc-2"],
    ]);
  });

  it("lists POP3 as the single INBOX maildrop with a message count", async () => {
    const folders = await listPop3Folders(secretsFor());
    assert.deepEqual(folders, [
      { path: POP3_FOLDER, name: POP3_FOLDER, delimiter: "/", messages: 2 },
    ]);
    assert.ok(server.commands.includes("STAT"));
  });

  it("searches locally with query and since, keeping dot-stuffed lines intact", async () => {
    const query = await searchPop3Messages(
      secretsFor(),
      "INBOX",
      "invoice",
      new Date("2025-11-01T00:00:00Z"),
      10,
    );
    assert.equal(query.length, 1);
    assert.equal(query[0].subject, "First invoice");
    assert.equal(query[0].messageId, "first@example.com");
    assert.equal(query[0].uid, 1);
    assert.match(query[0].snippet, /^\.leading dot/);

    const recent = await searchPop3Messages(
      secretsFor(),
      "INBOX",
      undefined,
      new Date("2025-12-02T00:00:00Z"),
      10,
    );
    assert.equal(recent.length, 1);
    assert.equal(recent[0].subject, "Report with attachment");
    assert.ok(server.commands.some((line) => line.startsWith("TOP ")));
  });

  it("falls back to RETR when the server does not implement TOP", async () => {
    const local = await startServer({ topSupported: false });
    try {
      const result = await searchPop3Messages(
        secretsFor(local),
        "INBOX",
        "Report",
        new Date("2025-01-01T00:00:00Z"),
        10,
      );
      assert.equal(result.length, 1);
      assert.equal(result[0].messageId, "second@example.com");
      assert.ok(local.commands.some((line) => line.startsWith("TOP ")));
      assert.ok(local.commands.some((line) => line.startsWith("RETR ")));
    } finally {
      await local.close();
    }
  });

  it("reads headers, body and attachments", async () => {
    const detail = await readPop3Message(secretsFor(), "INBOX", 2, {
      protocol: "pop3",
      body: "text",
    });
    assert.equal(detail.subject, "Report with attachment");
    assert.equal(detail.from, "Bob <bob@example.com>");
    assert.equal(detail.cc, "Carol <carol@example.com>");
    assert.match(detail.text, /Report body for search/);
    assert.equal(detail.attachments.length, 1);
    assert.deepEqual(detail.attachments[0], {
      part: "1",
      filename: "report.pdf",
      mime: "application/pdf",
      size: 9,
      inline: false,
    });
  });

  it("downloads an attachment by part number", async () => {
    const detail = await readPop3Message(secretsFor(), "INBOX", 2, {});
    const downloaded = await downloadPop3Parts(
      secretsFor(),
      "INBOX",
      2,
      detail.attachments,
      1024,
    );
    assert.equal(downloaded.length, 1);
    assert.equal(downloaded[0].buffer.toString("utf8"), "hello PDF");
    assert.equal(downloaded[0].truncated, false);
  });

  it("refuses folders other than INBOX", async () => {
    await assert.rejects(
      () => readPop3Message(secretsFor(), "Archive", 1, {}),
      (error) => error.code === "invalid_config",
    );
  });

  it("never sends a mailbox-mutating POP3 command", async () => {
    await searchPop3Messages(
      secretsFor(),
      "INBOX",
      "invoice",
      new Date("2025-01-01T00:00:00Z"),
      10,
    );
    await readPop3Message(secretsFor(), "INBOX", 1, {});
    const names = server.commands.map((line) => line.split(" ")[0]);
    for (const forbidden of ["DELE", "RSET", "APOP", "STLS"]) {
      assert.equal(names.includes(forbidden), false, `${forbidden} must not be sent`);
    }
    assert.ok(names.includes("QUIT"));
  });

  it("reports an auth failure without echoing the password", async () => {
    await assert.rejects(
      () =>
        listPop3Folders({
          ...secretsFor(),
          MAIL_POP3_PASSWORD: "wrong-secret-password",
        }),
      (error) => {
        assert.equal(error.code, "upstream_error");
        assert.match(error.message, /POP3 login was rejected/);
        assert.doesNotMatch(error.message, /wrong-secret-password/);
        return true;
      },
    );
  });
});
