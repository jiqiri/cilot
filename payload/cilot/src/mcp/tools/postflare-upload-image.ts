import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { requireCredential, resolveCredential } from "../credentials.js";
import { readOptionalString, readString, type McpTool, type ToolResult } from "../types.js";
import { resolveImageDir, wasGeneratedHere } from "./image-generate.js";

/**
 * Uploads a local media file into the Postflare workspace media library and returns the
 * media id that `postflare_*` post tools expect in their `media` arrays.
 *
 * Postflare's MCP surface has `upload_media_from_url` for public URLs and
 * `create_upload_link` for files on a user's device, but neither accepts a local file from
 * this machine without exposing it or asking the user to upload it. Its documented
 * terminal-agent upload endpoint is `POST <server>/api/media` with the workspace API key
 * and the raw bytes, which is what this tool wraps for images produced by `image_generate`.
 */

const MIME_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".mp4": "video/mp4",
};

const MAX_UPLOAD_BYTES = 90 * 1024 * 1024;
const TOKEN_HINT =
  "Set POSTFLARE_MCP_TOKEN in the OpenCode service environment, or store it in /vault.";

async function resolveMediaEndpoint(): Promise<string> {
  const mcp = await resolveCredential("POSTFLARE_MCP_URL");
  if (!mcp) {
    throw new Error(
      "Postflare is not configured. Set POSTFLARE_MCP_URL and POSTFLARE_MCP_TOKEN.",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(mcp);
  } catch {
    throw new Error(`POSTFLARE_MCP_URL is not a valid URL: ${mcp}`);
  }
  return new URL("/api/media", parsed.origin).toString();
}

function errorDetail(body: string): string {
  try {
    const parsed = JSON.parse(body) as { message?: string; error?: string };
    const message = parsed.message ?? parsed.error;
    if (message) return String(message).slice(0, 500);
  } catch {
    // Fall through to a bounded excerpt.
  }
  return body.replace(/\s+/g, " ").trim().slice(0, 500);
}

/**
 * Roots this tool may read from, enforced on the realpath so a symlink cannot escape.
 * Configured with POSTFLARE_UPLOAD_ALLOWED_ROOTS; defaults remain confined.
 */
function allowedRoots(): string[] {
  const configured = (process.env.POSTFLARE_UPLOAD_ALLOWED_ROOTS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  // The installer sets POSTFLARE_UPLOAD_ALLOWED_ROOTS to the generated-images directory.
  // Never add process.cwd() as a fallback: the MCP server runs inside the OpenCode service
  // and its working directory can be the owner's home, which would expose config,
  // credentials and other accounts' files to a tool that reads paths itself.
  if (configured.length > 0) return [...new Set(configured)];
  return [resolveImageDir()];
}

async function realpathOf(target: string): Promise<string> {
  const { realpath } = await import("fs/promises");
  const absolute = path.resolve(target);
  try {
    return await realpath(absolute);
  } catch {
    let current = absolute;
    const tail: string[] = [];
    for (;;) {
      const parent = path.dirname(current);
      if (parent === current) return absolute;
      tail.unshift(path.basename(current));
      current = parent;
      try {
        return path.join(await realpath(current), ...tail);
      } catch {
        continue;
      }
    }
  }
}

async function assertWithinAllowedRoot(candidate: string): Promise<string> {
  const resolved = await realpathOf(candidate);
  for (const root of allowedRoots()) {
    const resolvedRoot = await realpathOf(root);
    if (resolved === resolvedRoot) return resolved;
    if (resolved.startsWith(resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep)) {
      return resolved;
    }
  }
  throw new Error(
    "Refusing to read that path: it is outside the directories this tool may read. " +
      `Allowed roots: ${allowedRoots().join(", ")}. ` +
      "Copy the file into your workspace, or ask the operator to widen POSTFLARE_UPLOAD_ALLOWED_ROOTS.",
  );
}

/**
 * Refuses an image that lives in the shared generated-images directory but was not
 * produced in this MCP process, so one account cannot upload another account's image.
 */
async function assertOwnedGeneratedImage(localPath: string): Promise<void> {
  const imagesRoot = await realpathOf(resolveImageDir());
  const insideImagesRoot =
    localPath === imagesRoot || localPath.startsWith(imagesRoot + path.sep);
  if (!insideImagesRoot || wasGeneratedHere(localPath)) {
    return;
  }

  throw new Error(
    "Refusing to upload that file: it is in the shared generated-images directory but was not " +
      "generated in this session. Generate the image again with image_generate, or copy the file " +
      "into your workspace and upload the copy.",
  );
}

function extractMediaId(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const record = data as Record<string, unknown>;
  const direct = [record.id, record.mediaId, record.media_id];
  for (const value of direct) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  for (const nested of [record.media, record.data]) {
    if (nested && typeof nested === "object") {
      const found = extractMediaId(nested);
      if (found) return found;
    }
  }
  return undefined;
}

export const postflareUploadImageTool: McpTool = {
  name: "postflare_upload_image",
  description:
    "Upload a local image or video file into the Postflare workspace media library and return the media id. Use this after image_generate to attach a generated image to a Postflare post. For a public URL use postflare_upload_media_from_url; for a file on the user's device use postflare_create_upload_link.",
  inputSchema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Absolute path to the local file, as returned by image_generate.",
      },
      filename: {
        type: "string",
        description: "Optional filename to record on the upload.",
      },
    },
    required: ["path"],
    additionalProperties: false,
  },
  async run(args, context): Promise<ToolResult> {
    const token = await requireCredential("POSTFLARE_MCP_TOKEN", TOKEN_HINT);
    const raw = readString(args, "path");
    const filenameArg = readOptionalString(args, "filename");

    if (raw.startsWith("data:")) {
      throw new Error(
        "Data URIs are not accepted. Pass a saved file path from image_generate instead.",
      );
    }
    if (/^https?:\/\//i.test(raw)) {
      throw new Error(
        "This tool uploads local files. For a remote URL use postflare_upload_media_from_url instead.",
      );
    }

    const requested = path.resolve(
      raw.startsWith("~") ? path.join(os.homedir(), raw.slice(1)) : raw,
    );
    const localPath = await assertWithinAllowedRoot(requested);
    await assertOwnedGeneratedImage(localPath);

    let bytes: Buffer;
    try {
      bytes = await fs.readFile(localPath);
    } catch {
      throw new Error(`Cannot read file: ${localPath}`);
    }
    if (bytes.length === 0) throw new Error(`File is empty: ${localPath}`);
    if (bytes.length > MAX_UPLOAD_BYTES) {
      throw new Error(
        `File is too large (${bytes.length} bytes); Postflare accepts up to ${MAX_UPLOAD_BYTES} bytes per upload.`,
      );
    }

    const ext = path.extname(localPath).toLowerCase();
    const mime = MIME_TYPES[ext];
    if (!mime) {
      throw new Error(
        `Unsupported file type "${ext || "none"}". Allowed: ${Object.keys(MIME_TYPES).join(", ")}`,
      );
    }

    const filename = (filenameArg || path.basename(localPath)).replace(/[/\\]/g, "-");
    const response = await fetch(await resolveMediaEndpoint(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": mime,
        "X-Filename": filename,
      },
      body: new Uint8Array(bytes),
      signal: context.signal,
    });

    const body = await response.text();
    if (!response.ok) {
      throw new Error(`Postflare upload failed (${response.status}): ${errorDetail(body)}`);
    }

    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      throw new Error("Postflare returned invalid JSON.");
    }
    const mediaId = extractMediaId(data);
    if (!mediaId) {
      throw new Error(`Postflare did not return a media id. Response: ${body.slice(0, 300)}`);
    }

    return {
      text:
        `Uploaded ${filename} (${mime}, ${bytes.length} bytes) to Postflare.\n` +
        `media id: ${mediaId}\n` +
        `Use this exact id in create_post media arrays (for example accounts[].media or media).`,
      metadata: {
        id: mediaId,
        filename,
        mime,
        bytes: bytes.length,
        localPath,
      },
    };
  },
};
