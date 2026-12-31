import { promises as fs } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { config } from "../../config.js";
import { logger } from "../../utils/logger.js";
import { userWorkspaceBase } from "./workspace-paths.js";
import type { InstalledAddon } from "./addon-manifest-service.js";

/**
 * The MCP entry and the agent permission are the two machine-level switches.
 *
 * Enabling writes both and restarts the server; disabling removes both. Everything else —
 * policy, profile, credentials — lives outside `opencode.jsonc`, so a config rewrite can
 * never lose them. The file is rewritten as plain JSON: `opencode mcp add` already normalises
 * it that way, and a JSONC parser dependency would be a new failure mode for no gain.
 */

const execFileAsync = promisify(execFile);

export class AddonRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AddonRegistryError";
  }
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Remove // and block comments, respecting strings. Comments are not preserved on save. */
export function stripJsonComments(raw: string): string {
  let output = "";
  let inString = false;
  let inLine = false;
  let inBlock = false;
  let escaped = false;

  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index] ?? "";
    const next = raw[index + 1] ?? "";

    if (inLine) {
      if (character === "\n") {
        inLine = false;
        output += character;
      }
      continue;
    }
    if (inBlock) {
      if (character === "*" && next === "/") {
        inBlock = false;
        index += 1;
      }
      continue;
    }
    if (inString) {
      output += character;
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }

    if (character === '"') {
      inString = true;
      output += character;
      continue;
    }
    if (character === "/" && next === "/") {
      inLine = true;
      index += 1;
      continue;
    }
    if (character === "/" && next === "*") {
      inBlock = true;
      index += 1;
      continue;
    }
    output += character;
  }

  return output;
}

export async function readOpencodeConfig(): Promise<JsonRecord> {
  let raw: string;
  try {
    raw = await fs.readFile(config.addons.opencodeConfig, "utf8");
  } catch (error) {
    throw new AddonRegistryError(
      `Could not read ${config.addons.opencodeConfig}: ${(error as Error).message}`,
    );
  }
  try {
    const parsed: unknown = JSON.parse(stripJsonComments(raw));
    if (!isRecord(parsed)) throw new Error("not an object");
    return parsed;
  } catch (error) {
    throw new AddonRegistryError(
      `${path.basename(config.addons.opencodeConfig)} is not valid JSON: ${(error as Error).message}`,
    );
  }
}

async function writeOpencodeConfig(document: JsonRecord): Promise<void> {
  const file = config.addons.opencodeConfig;
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temporary, file);
}

function serversOf(document: JsonRecord): JsonRecord {
  const mcp = isRecord(document.mcp) ? document.mcp : {};
  const servers = isRecord(mcp.servers) ? mcp.servers : {};
  document.mcp = { ...mcp, servers };
  return servers;
}

export async function isAddonEnabled(id: string): Promise<boolean> {
  try {
    const document = await readOpencodeConfig();
    return Boolean(serversOf(document)[id]);
  } catch {
    return false;
  }
}

export async function enabledAddonIds(): Promise<Set<string>> {
  try {
    return new Set(Object.keys(serversOf(await readOpencodeConfig())));
  } catch {
    return new Set();
  }
}

function entryFor(addon: InstalledAddon): JsonRecord {
  if (!addon.manifest) throw new AddonRegistryError("The add-on manifest is invalid.");
  return {
    type: "local",
    command: [process.execPath, path.resolve(addon.root, addon.manifest.entry)],
    environment: {
      CILOT_ADDON_ID: addon.id,
      CILOT_ADDON_CONFIG_ROOT: addon.configRoot,
      CILOT_ADDON_STATE_ROOT: addon.stateRoot,
      // The add-on derives the account from its cwd; this is the root that cwd sits under.
      CILOT_USER_ROOT: userWorkspaceBase(),
    },
    // Code-mode would let the model compose calls in a runtime. Add-on tools touch private
    // data, so they are offered directly, exactly like the bot's own `telegram` server.
    codemode: false,
  };
}

/**
 * Enabling only registers the MCP server. Agent permissions are owned by the agent files
 * themselves (`agents/<name>.md`), so enabling or disabling an add-on never rewrites them.
 * If an add-on is disabled or removed its tools are simply unavailable; an allow rule left in
 * an agent is harmless and starts working again when the server returns.
 */
export async function enableAddon(addon: InstalledAddon): Promise<void> {
  const document = await readOpencodeConfig();
  const servers = serversOf(document);
  servers[addon.id] = entryFor(addon);
  await writeOpencodeConfig(document);

  await restartServer();
  logger.info(`[Addons] Enabled ${addon.id}`);
}

/** Removing the MCP server leaves agent permission rules untouched (agent is the source of truth). */
export async function disableAddon(addon: InstalledAddon): Promise<void> {
  const document = await readOpencodeConfig();
  const servers = serversOf(document);
  if (servers[addon.id]) {
    delete servers[addon.id];
    await writeOpencodeConfig(document);
  }

  await restartServer();
  logger.info(`[Addons] Disabled ${addon.id}`);
}

async function listAgentNames(): Promise<string[]> {
  try {
    return (await fs.readdir(config.addons.agentsDir))
      .filter((name) => name.endsWith(".md"))
      .map((name) => name.slice(0, -3));
  } catch {
    return [];
  }
}

function agentAllowsNamespace(frontmatter: string, addonId: string): boolean {
  const escapedId = addonId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lines = frontmatter.split(/\r?\n/);
  const v1 = new RegExp(`^\\s*["']?${escapedId}_\\*["']?\\s*:\\s*allow\\b`);
  if (lines.some((line) => v1.test(line))) return true;

  const action = new RegExp(`^(\\s*)-\\s+action:\\s*["']?${escapedId}_\\*["']?\\s*$`);
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index]?.match(action);
    if (!match) continue;
    const indent = match[1]?.length ?? 0;
    let allowed = false;
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next] ?? "";
      if (!line.trim()) continue;
      const leading = line.match(/^(\s*)/)?.[1]?.length ?? 0;
      if (leading <= indent || line.trimStart().startsWith("- ")) break;
      if (/^\s*effect:\s*allow\b/.test(line)) {
        allowed = true;
        break;
      }
    }
    if (allowed) return true;
  }
  return false;
}

/**
 * Agent files whose own permission rules already allow the add-on namespace (`<id>_*`).
 * This is informational for `/addons` — the agent file is the source of truth and the bot
 * never edits it when enabling or disabling the add-on.
 */
export async function agentsAllowingAddon(addonId: string): Promise<string[]> {
  const allowed: string[] = [];
  for (const agent of await listAgentNames()) {
    try {
      const raw = await fs.readFile(path.join(config.addons.agentsDir, `${agent}.md`), "utf8");
      const frontmatter = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
      if (agentAllowsNamespace(frontmatter, addonId)) allowed.push(agent);
    } catch {
      // An unreadable or absent agent cannot allow anything; omit it.
    }
  }
  return allowed.sort();
}

export async function restartServer(): Promise<void> {
  const env = { ...process.env };
  if (!env.XDG_RUNTIME_DIR && typeof process.getuid === "function") {
    env.XDG_RUNTIME_DIR = `/run/user/${process.getuid()}`;
  }
  try {
    await execFileAsync("systemctl", ["--user", "restart", config.addons.serverUnit], {
      timeout: 20_000,
      env,
    });
    logger.info(`[Addons] Restarted ${config.addons.serverUnit}`);
  } catch (error) {
    throw new AddonRegistryError(
      `Could not restart ${config.addons.serverUnit}: ${(error as Error).message}`,
    );
  }
}
