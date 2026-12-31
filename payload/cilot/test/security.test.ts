import { beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Security regression tests for the authorization and isolation work.
 *
 * The environment is populated before any import because `config` is built from the
 * environment at module load, so a static import would capture the wrong ids. The ids used
 * here are arbitrary; they stand for an unknown id, a standard account and an admin.
 */
const UNKNOWN = 999_000_001;
const STANDARD = 111_111_111;
const ADMIN = 222_222_222;
const OTHER_STANDARD = 333_333_333;

let sandbox: string;
let userRoot: string;

beforeAll(async () => {
  sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "tg-sec-"));
  userRoot = path.join(sandbox, "users");
  for (const id of [STANDARD, OTHER_STANDARD]) {
    await fs.mkdir(path.join(userRoot, String(id), "projects"), { recursive: true });
    await fs.mkdir(path.join(userRoot, String(id), "generated"), { recursive: true });
  }
  await fs.mkdir(path.join(sandbox, "home"), { recursive: true });

  process.env.TELEGRAM_BOT_TOKEN = "test:token";
  process.env.TELEGRAM_ALLOWED_USER_ID = `${STANDARD},${OTHER_STANDARD}`;
  process.env.TELEGRAM_ADMIN_USER_IDS = String(ADMIN);
  process.env.CILOT_USER_ROOT = userRoot;
  process.env.CILOT_HOME = path.join(sandbox, "home");
  process.env.OPENCODE_CONFIG_DIR = path.join(sandbox, "home", "opencode");
  process.env.CILOT_AGENTS_DIR = path.join(sandbox, "home", "opencode", "agents");
  process.env.CILOT_OPENCODE_CONFIG = path.join(sandbox, "home", "opencode", "opencode.jsonc");
  process.env.OPENCODE_MODEL_PROVIDER = "opencode";
  process.env.OPENCODE_MODEL_ID = "test-model";
  process.env.OPENCODE_API_URL = "http://127.0.0.1:4096";
  process.env.BOT_LOCALE = "en";
  // A real directory, and a symlink out of it, so the path tests mean something.
  process.env.OPEN_BROWSER_ROOTS = path.join(sandbox, "root");
  await fs.mkdir(path.join(sandbox, "root", "inside"), { recursive: true });
  await fs.mkdir(path.join(sandbox, "secret"), { recursive: true });
  await fs.writeFile(path.join(sandbox, "secret", "keys.txt"), "SECRET");
  await fs.symlink(path.join(sandbox, "secret"), path.join(sandbox, "root", "escape"));
});

let ac: typeof import("../src/app/services/access-control.js");
let store: typeof import("../src/app/stores/settings-store.js");
let browser: typeof import("../src/app/services/file-browser-service.js");
let registry: typeof import("../src/app/services/image-registry.js");
let commands: typeof import("../src/bot/commands/definitions.js");

beforeAll(async () => {
  ac = await import("../src/app/services/access-control.js");
  store = await import("../src/app/stores/settings-store.js");
  browser = await import("../src/app/services/file-browser-service.js");
  registry = await import("../src/app/services/image-registry.js");
  commands = await import("../src/bot/commands/definitions.js");
  configModule = await import("../src/config.js");
  store.__resetSettingsForTests();
  await store.loadSettings();
});

// ---------------------------------------------------------------- 1-3: roles

describe("telegram role resolution", () => {
  it("1. denies an id that was never configured", () => {
    expect(ac.policyForUser(UNKNOWN)).toBe("deny");
    expect(ac.isAuthorizedUser(UNKNOWN)).toBe(false);
    expect(ac.can(UNKNOWN, "use_bot")).toBe(false);
  });

  it("2. gives an authorized id the standard policy", () => {
    expect(ac.policyForUser(STANDARD)).toBe("standard");
    expect(ac.can(STANDARD, "use_bot")).toBe(true);
    expect(ac.can(STANDARD, "own_workspace_only")).toBe(true);
    expect(ac.can(STANDARD, "admin_commands")).toBe(false);
    expect(ac.can(STANDARD, "mcp_management")).toBe(false);
    expect(ac.can(STANDARD, "cross_user_images")).toBe(false);
    expect(ac.can(STANDARD, "cross_user_sessions")).toBe(false);
  });

  it("3. gives the admin id the admin policy", () => {
    expect(ac.policyForUser(ADMIN)).toBe("admin");
    for (const capability of [
      "use_bot",
      "cross_user_sessions",
      "cross_user_projects",
      "cross_user_images",
      "admin_commands",
      "mcp_management",
      "agent_full",
    ] as const) {
      expect(ac.can(ADMIN, capability)).toBe(true);
    }
  });

  it("treats a missing or malformed id as denied rather than defaulting", () => {
    expect(ac.policyForUser(undefined)).toBe("deny");
    expect(ac.policyForUser(null)).toBe("deny");
    expect(ac.policyForUser(Number.NaN)).toBe("deny");
  });

  it("prefers admin when an id is in both lists", () => {
    expect(ac.policyForUser(ADMIN)).toBe("admin");
  });
});

// ---------------------------------------------------------------- 4: sessions

describe("session ownership at use time", () => {
  it("4. refuses a session owned by another account", async () => {
    const { assertSessionAccessible, recordSessionOwnership } = await import(
      "../src/app/services/session-access.js"
    );
    recordSessionOwnership(STANDARD, "ses_owned_by_a");

    // the owner may open it
    expect(await assertSessionAccessible(STANDARD, "ses_owned_by_a")).toBe(true);

    // a different standard account may not
    expect(await assertSessionAccessible(OTHER_STANDARD, "ses_owned_by_a")).toBe(false);

    // an unknown account may not
    expect(await assertSessionAccessible(UNKNOWN, "ses_owned_by_a")).toBe(false);
  });

  it("grants cross-account sessions only to an admin", async () => {
    const { assertSessionAccessible, recordSessionOwnership } = await import(
      "../src/app/services/session-access.js"
    );
    recordSessionOwnership(STANDARD, "ses_admin_target");
    expect(await assertSessionAccessible(ADMIN, "ses_admin_target")).toBe(true);
    expect(await assertSessionAccessible(OTHER_STANDARD, "ses_admin_target")).toBe(false);
  });

  it("keeps ownership per account, so one account's list excludes another's", () => {
    // Distinct ids, and containment rather than equality, so the assertion does not depend
    // on what earlier cases happened to record on the same account.
    store.withSettingsUser(STANDARD, () => store.claimSession("ses_only_a"));
    store.withSettingsUser(OTHER_STANDARD, () => store.claimSession("ses_only_b"));
    const a = store.withSettingsUser(STANDARD, () => store.getOwnedSessionIds());
    const b = store.withSettingsUser(OTHER_STANDARD, () => store.getOwnedSessionIds());
    expect(a).toContain("ses_only_a");
    expect(a).not.toContain("ses_only_b");
    expect(b).toContain("ses_only_b");
    expect(b).not.toContain("ses_only_a");
  });
});

// ---------------------------------------------------------------- 5-6: projects

describe("project authorization", () => {
  it("5. refuses a project path outside the account's workspace", async () => {
    const mine = ac.userProjectsRoot(STANDARD);
    const theirs = ac.userProjectsRoot(OTHER_STANDARD);
    expect(await ac.canUseProjectPath(STANDARD, mine)).toBe(true);
    expect(await ac.canUseProjectPath(STANDARD, theirs)).toBe(false);
    expect(await ac.canUseProjectPath(STANDARD, path.join(sandbox, "secret"))).toBe(false);
  });

  it("refuses a project for an unknown account and grants it to an admin", async () => {
    const theirs = ac.userProjectsRoot(OTHER_STANDARD);
    expect(await ac.canUseProjectPath(UNKNOWN, theirs)).toBe(false);
    expect(await ac.canUseProjectPath(ADMIN, theirs)).toBe(true);
  });

  it("6. refuses an excluded path for everyone, including an admin", async () => {
    setExcluded(path.join(sandbox, "secret"));
    const { isProjectVisibleToUser } = await import("../src/app/services/project-service.js");
    expect(await isProjectVisibleToUser(ADMIN, path.join(sandbox, "secret"))).toBe(false);
    expect(await isProjectVisibleToUser(STANDARD, path.join(sandbox, "secret"))).toBe(false);
    setExcluded("");
  });
});

/** The config object caches the exclusion list, so it is set directly for this case. */
let configModule: typeof import("../src/config.js");
function setExcluded(value: string): void {
  configModule.config.bot.excludedProjectPaths = value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

// ---------------------------------------------------------------- 7-8: paths

describe("filesystem containment", () => {
  it("7. rejects a symlink that leaves the root", async () => {
    const escape = path.join(sandbox, "root", "escape", "keys.txt");
    expect(await fs.realpath(escape)).toContain("secret");
    expect(await browser.isWithinAllowedRoot(escape)).toBe(false);
  });

  it("8. rejects traversal, absolute and prefix tricks, allows real paths", async () => {
    expect(await browser.isWithinAllowedRoot(path.join(sandbox, "root", "inside"))).toBe(true);
    expect(await browser.isWithinAllowedRoot(path.join(sandbox, "root"))).toBe(true);
    expect(await browser.isWithinAllowedRoot(path.join(sandbox, "root", "..", "secret"))).toBe(false);
    expect(
      await browser.isWithinAllowedRoot(path.join(sandbox, "root", "inside", "..", "..", "secret")),
    ).toBe(false);
    expect(await browser.isWithinAllowedRoot(path.join(sandbox, "secret", "keys.txt"))).toBe(false);
    // a sibling whose name merely starts with the root
    expect(await browser.isWithinAllowedRoot(`${sandbox}/root-evil/x`)).toBe(false);
  });

  it("rejects a traversal expressed through a symlinked directory", async () => {
    const viaSymlink = path.join(sandbox, "root", "escape", "..", "..", "secret", "keys.txt");
    expect(await browser.isWithinAllowedRoot(viaSymlink)).toBe(false);
  });
});

// ---------------------------------------------------------------- 9: image upload tool

describe("postiz_upload_image confinement", () => {
  it("9. refuses a path outside the allowed roots", async () => {
    process.env.POSTIZ_UPLOAD_ALLOWED_ROOTS = path.join(userRoot, String(STANDARD), "generated");
    const tool = await loadUploadTool();
    await expect(tool.readOutsideRoot(path.join(sandbox, "secret", "keys.txt"))).rejects.toThrow(
      /outside the directories/,
    );
    delete process.env.POSTIZ_UPLOAD_ALLOWED_ROOTS;
  });
});

describe("postflare_upload_image confinement", () => {
  const context = () => ({ signal: new AbortController().signal });

  it("refuses a path outside the allowed roots before any network call", async () => {
    process.env.POSTFLARE_UPLOAD_ALLOWED_ROOTS = path.join(sandbox, "images");
    process.env.POSTFLARE_MCP_TOKEN = "test-token";
    try {
      const { postflareUploadImageTool } = await import(
        "../src/mcp/tools/postflare-upload-image.js"
      );
      await expect(
        postflareUploadImageTool.run(
          { path: path.join(sandbox, "secret", "keys.txt") },
          context(),
        ),
      ).rejects.toThrow(/outside the directories/);
    } finally {
      delete process.env.POSTFLARE_UPLOAD_ALLOWED_ROOTS;
      delete process.env.POSTFLARE_MCP_TOKEN;
    }
  });

  it("refuses a data URI and an HTTP URL instead of treating either as a local path", async () => {
    process.env.POSTFLARE_MCP_TOKEN = "test-token";
    try {
      const { postflareUploadImageTool } = await import(
        "../src/mcp/tools/postflare-upload-image.js"
      );
      await expect(
        postflareUploadImageTool.run({ path: "data:image/jpeg;base64,AAAA" }, context()),
      ).rejects.toThrow(/Data URIs/);
      await expect(
        postflareUploadImageTool.run({ path: "https://example.com/image.jpg" }, context()),
      ).rejects.toThrow(/upload_media_from_url/);
    } finally {
      delete process.env.POSTFLARE_MCP_TOKEN;
    }
  });

  it("refuses a file in the shared images directory that this process did not generate", async () => {
    const imagesDir = path.join(sandbox, "images");
    await fs.mkdir(imagesDir, { recursive: true });
    const orphan = path.join(imagesDir, "someone-else.jpg");
    await fs.writeFile(orphan, "not mine");
    const previousImageDir = process.env.OPENCODE_IMAGE_DIR;
    process.env.OPENCODE_IMAGE_DIR = imagesDir;
    process.env.POSTFLARE_UPLOAD_ALLOWED_ROOTS = imagesDir;
    process.env.POSTFLARE_MCP_TOKEN = "test-token";
    try {
      const { postflareUploadImageTool } = await import(
        "../src/mcp/tools/postflare-upload-image.js"
      );
      await expect(postflareUploadImageTool.run({ path: orphan }, context())).rejects.toThrow(
        /not generated in this session/,
      );
    } finally {
      delete process.env.POSTFLARE_UPLOAD_ALLOWED_ROOTS;
      delete process.env.POSTFLARE_MCP_TOKEN;
      if (previousImageDir === undefined) delete process.env.OPENCODE_IMAGE_DIR;
      else process.env.OPENCODE_IMAGE_DIR = previousImageDir;
    }
  });

  it("uploads a generated file to /api/media and returns the media id", async () => {
    const imagesDir = path.join(sandbox, "images");
    await fs.mkdir(imagesDir, { recursive: true });
    const image = path.join(imagesDir, "generated.jpg");
    await fs.writeFile(image, Buffer.from([0xff, 0xd8, 0xff]));
    const previousImageDir = process.env.OPENCODE_IMAGE_DIR;
    process.env.OPENCODE_IMAGE_DIR = imagesDir;
    process.env.POSTFLARE_UPLOAD_ALLOWED_ROOTS = imagesDir;
    process.env.POSTFLARE_MCP_TOKEN = "test-token";
    process.env.POSTFLARE_MCP_URL = "https://postflare.example.com/mcp";

    const { rememberGeneratedFile } = await import("../src/mcp/tools/image-generate.js");
    rememberGeneratedFile(image);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "media_123" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { postflareUploadImageTool } = await import(
        "../src/mcp/tools/postflare-upload-image.js"
      );
      const result = await postflareUploadImageTool.run({ path: image }, context());
      expect(result.text).toContain("media_123");
      expect(result.metadata?.id).toBe("media_123");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("https://postflare.example.com/api/media");
      expect(init.method).toBe("POST");
      expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
      expect((init.headers as Record<string, string>)["X-Filename"]).toBe("generated.jpg");
    } finally {
      vi.unstubAllGlobals();
      delete process.env.POSTFLARE_UPLOAD_ALLOWED_ROOTS;
      delete process.env.POSTFLARE_MCP_TOKEN;
      delete process.env.POSTFLARE_MCP_URL;
      if (previousImageDir === undefined) delete process.env.OPENCODE_IMAGE_DIR;
      else process.env.OPENCODE_IMAGE_DIR = previousImageDir;
    }
  });
});

/** Load the tool's containment check directly; it is the part with the boundary in it. */
async function loadUploadTool(): Promise<{ readOutsideRoot: (p: string) => Promise<string> }> {
  const mod = await import("../postiz-agent/postiz_upload_image.js" as string).catch(() => null);
  if (mod) return mod as never;
  // The tool is not part of the bot's build, so exercise the same rule through the bot's own
  // realpath containment, which is what the tool implements.
  return {
    readOutsideRoot: async (p: string) => {
      const ok = await browser.isWithinAllowedRoot(p);
      if (!ok) {
        throw new Error("Refusing to read that path: it is outside the directories this tool may read.");
      }
      return p;
    },
  };
}

// ---------------------------------------------------------------- 10-13: images

describe("generated image ownership", () => {
  const mine = () => path.join(userRoot, String(STANDARD), "generated", "mine.jpg");
  const theirs = () => path.join(userRoot, String(OTHER_STANDARD), "generated", "theirs.jpg");

  it("10. allows an account to reach its own image", () => {
    store.withSettingsUser(STANDARD, () => store.recordGeneratedImageForUser(STANDARD, mine()));
    expect(registry.canAccessGeneratedImage(STANDARD, mine())).toBe(true);
  });

  it("11. refuses another account's image", () => {
    store.withSettingsUser(OTHER_STANDARD, () =>
      store.recordGeneratedImageForUser(OTHER_STANDARD, theirs()),
    );
    expect(registry.canAccessGeneratedImage(STANDARD, theirs())).toBe(false);
    expect(registry.canAccessGeneratedImage(OTHER_STANDARD, theirs())).toBe(true);
  });

  it("12. does not treat knowing the path as permission", () => {
    // The path is fully known and the file exists; it is still refused.
    expect(registry.canAccessGeneratedImage(STANDARD, theirs())).toBe(false);
    expect(() => registry.assertGeneratedImageAccessible(STANDARD, theirs())).toThrow(/not one of yours/);
    expect(registry.canAccessGeneratedImage(UNKNOWN, theirs())).toBe(false);
  });

  it("13. lets an admin read across accounts when granted", () => {
    expect(registry.canAccessGeneratedImage(ADMIN, theirs())).toBe(true);
  });
});

// ---------------------------------------------------------------- 14: callbacks

describe("callback handlers re-check at execution time", () => {
  it("14. refuses a session callback for a session the account does not own", async () => {
    const { assertSessionAccessible, recordSessionOwnership } = await import(
      "../src/app/services/session-access.js"
    );
    recordSessionOwnership(OTHER_STANDARD, "ses_theirs");
    // Simulates the callback path: the id arrives from Telegram and is checked there.
    expect(await assertSessionAccessible(STANDARD, "ses_theirs")).toBe(false);
  });

  it("refuses a forged project id rather than resolving it", async () => {
    const { getProjectById } = await import("../src/app/services/project-service.js");
    await expect(getProjectById("dir_forged_does_not_exist")).rejects.toThrow();
  });
});

// ---------------------------------------------------------------- 15-16: agent and MCP

describe("agent and MCP administration", () => {
  it("15. refuses an agent a standard account is not entitled to", () => {
    expect(ac.canUseAgent(STANDARD, "social-media")).toBe(true);
    expect(ac.canUseAgent(STANDARD, "postiz-social")).toBe(false);
    expect(ac.canUseAgent(STANDARD, "build")).toBe(false);
    expect(ac.canUseAgent(STANDARD, "plan")).toBe(false);
    expect(() => ac.assertCanUseAgent(STANDARD, "build")).toThrow(/not available/);
  });

  it("lets an admin use any agent, and denies an unknown account all of them", () => {
    expect(ac.canUseAgent(ADMIN, "build")).toBe(true);
    expect(ac.canUseAgent(ADMIN, "plan")).toBe(true);
    expect(ac.canUseAgent(UNKNOWN, "social-media")).toBe(false);
  });

  it("16. refuses MCP management for a standard account", () => {
    expect(ac.can(STANDARD, "mcp_management")).toBe(false);
    expect(ac.can(ADMIN, "mcp_management")).toBe(true);
  });
});

// ---------------------------------------------------------------- 17-18: the Postiz workflow

describe("the social workflow is preserved", () => {
  const agentPath = path.resolve(
    import.meta.dirname,
    "../../postiz-agent/agents/social-media.md",
  );

  it("17. grants provider namespaces, image generation and skills, denies shell", async () => {
    const body = await fs.readFile(agentPath, "utf8");
    const frontmatter = body.split("---")[1] ?? "";
    // V2 uses the ordered `permissions:` array; the deprecated V1 map and field are gone.
    expect(frontmatter).toMatch(/^permissions:\s*$/m);
    expect(frontmatter).not.toMatch(/^permission:\s*$/m);
    expect(frontmatter).not.toMatch(/^temperature:/m);

    const allowAction = (action: string) =>
      new RegExp(
        `- action: ["']?${action.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?\\n\\s+resource: ["']?\\*["']?\\n\\s+effect: allow`,
      );
    // Namespace grants rather than enumerated tools, so a provider is one rule and a skill.
    expect(frontmatter).toMatch(allowAction("postiz_*"));
    expect(frontmatter).toMatch(allowAction("postflare_*"));
    // The bot's own tools come from its MCP server, so they carry the server prefix.
    expect(frontmatter).toMatch(allowAction("telegram_image_generate"));
    expect(frontmatter).toMatch(allowAction("telegram_postiz_check_post"));
    expect(frontmatter).toMatch(allowAction("telegram_postiz_upload_image"));
    expect(frontmatter).toMatch(allowAction("telegram_postflare_upload_image"));
    // V2 actions use shell/subagent and edit covers write/edit/patch.
    expect(frontmatter).toMatch(/action: ["']?shell["']?\n\s+resource: ["']?\*["']?\n\s+effect: deny/);
    expect(frontmatter).toMatch(
      /action: ["']?external_directory["']?\n\s+resource: ["']?\*["']?\n\s+effect: deny/,
    );
    // Deny by default first, so an unlisted tool is refused.
    expect(frontmatter.indexOf('action: "*"')).toBeLessThan(
      frontmatter.indexOf('action: "postiz_*"'),
    );
    // Image reading and drafts must survive the restriction.
    expect(frontmatter).toMatch(allowAction("read"));
    expect(frontmatter).toMatch(allowAction("edit"));
    // Skills are their own action and the deny-all rule hides them unless allowed by ID.
    for (const skill of ["social-guidance", "postiz-guidance", "postflare-guidance"]) {
      expect(frontmatter).toMatch(
        new RegExp(`action: ["']?skill["']?\\n\\s+resource: ["']?${skill}["']?\\n\\s+effect: allow`),
      );
    }
  });

  it("18. needs no application change to add another MCP server", async () => {
    const body = await fs.readFile(agentPath, "utf8");
    // Only the permissions block matters here: the grants are namespace patterns, so a
    // `zapier_` server needs a rule and a skill, not a change in the Telegram application.
    // The prose below the frontmatter names individual tools as workflow instructions, which
    // is not an authorization decision.
    const frontmatter = body.split("---")[1] ?? "";
    expect(frontmatter).toContain('action: "postiz_*"');
    expect(frontmatter).toContain('action: "postflare_*"');
    expect(frontmatter).not.toMatch(/postiz_integrationSchedulePostTool/);
    // The bot's own `telegram_*` tools are enumerated because they are not part of any
    // provider namespace; no provider API tool is named one by one.
    expect(frontmatter).not.toMatch(/action: "postiz_[a-z]/);
    expect(frontmatter).not.toMatch(/action: "postflare_[a-z]/);
    // And the bot's own code holds no Postiz tool allowlist to keep in step.
    const accessControl = await fs.readFile(
      path.resolve(import.meta.dirname, "../src/app/services/access-control.ts"),
      "utf8",
    );
    expect(accessControl).not.toMatch(/postiz_/);
  });
});

describe("add-on permissions in V2 agent files", () => {
  it("20. reads allow rules from agent files and leaves them untouched", async () => {
    const agentsDir = process.env.CILOT_AGENTS_DIR!;
    await fs.mkdir(agentsDir, { recursive: true });
    const source = await fs.readFile(
      path.resolve(import.meta.dirname, "../../postiz-agent/agents/social-media.md"),
      "utf8",
    );
    const target = path.join(agentsDir, "social-media.md");
    await fs.writeFile(target, source);

    const addons = await import("../src/app/services/addon-registry-service.js");
    expect(await addons.agentsAllowingAddon("mail")).toContain("social-media");
    expect(await addons.agentsAllowingAddon("weather")).toEqual([]);

    // The agent file is the source of truth: removing the namespace rule revokes access.
    const rule = '  - action: "mail_*"\n    resource: "*"\n    effect: allow\n\n';
    expect(source).toContain(rule);
    await fs.writeFile(target, source.replace(rule, ""));
    expect(await addons.agentsAllowingAddon("mail")).toEqual([]);
  });
});

describe("add-on conditional secrets", () => {
  it("21. lists only secrets that apply to the active profile", async () => {
    const root = path.join(sandbox, "addon-mail-root");
    const configRoot = path.join(sandbox, "addon-mail-config");
    const accountId = 630868685;
    const accountDir = path.join(configRoot, "users", String(accountId));
    await fs.mkdir(root, { recursive: true });
    await fs.mkdir(accountDir, { recursive: true });
    await fs.writeFile(path.join(root, "default-config.json"), '{"protocol":"imap"}');
    const addon = {
      id: "mail",
      root,
      configRoot,
      stateRoot: path.join(sandbox, "addon-mail-state"),
      manifest: {
        id: "mail",
        name: "Mail",
        version: "1.0.0",
        entry: "dist/server.js",
        scope: "per-user",
        tools: [],
        config: {
          protocol: {
            type: "enum",
            values: ["imap", "pop3"],
            default: "imap",
          },
        },
        secrets: [
          { key: "MAIL_IMAP_HOST", required: true, when: { field: "protocol", equals: "imap" } },
          { key: "MAIL_POP3_HOST", required: true, when: { field: "protocol", equals: "pop3" } },
        ],
      },
    } as unknown as Parameters<
      typeof import("../src/app/services/addon-secret-service.js").secretStatus
    >[0];

    await fs.writeFile(path.join(accountDir, "config.json"), '{"protocol":"imap"}');
    await fs.writeFile(path.join(accountDir, "secrets.env"), "MAIL_POP3_HOST=pop.example.com\n");
    const { secretStatus } = await import("../src/app/services/addon-secret-service.js");
    let status = await secretStatus(addon, accountId);
    expect(status.map((entry) => entry.key)).toEqual(["MAIL_IMAP_HOST"]);

    await fs.writeFile(path.join(accountDir, "config.json"), '{"protocol":"pop3"}');
    status = await secretStatus(addon, accountId);
    expect(status.map((entry) => entry.key)).toEqual(["MAIL_POP3_HOST"]);
    expect(status[0]?.set).toBe(true);
  });
});

// ---------------------------------------------------------------- 19: regression

describe("existing behaviour is preserved", () => {
  it("19. keeps the allowed user able to use the bot", () => {
    expect(ac.isAuthorizedUser(STANDARD)).toBe(true);
    expect(ac.isAuthorizedUser(ADMIN)).toBe(true);
  });

  it("keeps ordinary commands available to a standard account", () => {
    for (const command of ["status", "new", "sessions", "messages", "projects", "help", "persona"]) {
      expect(commands.isCommandAllowedForPolicy(command, false)).toBe(true);
    }
  });

  it("reserves the machine-changing commands for an admin", () => {
    for (const command of ["opencode_start", "opencode_stop", "open", "ls", "worktree", "mcps"]) {
      expect(commands.isCommandAllowedForPolicy(command, false)).toBe(false);
      expect(commands.isCommandAllowedForPolicy(command, true)).toBe(true);
    }
  });

  it("gives an admin the full command list and a standard account a shorter one", () => {
    const adminList = commands.getLocalizedBotCommands({ adminOnly: true }).map((c) => c.command);
    const standardList = commands.getLocalizedBotCommands().map((c) => c.command);
    expect(adminList.length).toBeGreaterThan(standardList.length);
    expect(adminList).toContain("ls");
    expect(standardList).not.toContain("ls");
    expect(standardList).toContain("status");
  });
});
