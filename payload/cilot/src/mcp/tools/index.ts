import { imageGenerateTool } from "./image-generate.js";
import { postizCheckPostTool } from "./postiz-check-post.js";
import { postizUploadImageTool } from "./postiz-upload-image.js";
import { postflareUploadImageTool } from "./postflare-upload-image.js";
import type { McpTool } from "../types.js";

/**
 * The tools this server publishes.
 *
 * These are the local adapters the bot itself must host: image generation, Postiz's content
 * check and upload, and Postflare's upload. The `postiz_*` and `postflare_*` publishing
 * tools themselves arrive from each provider's remote MCP server and are not duplicated
 * here.
 */
export const tools: McpTool[] = [
  imageGenerateTool,
  postizCheckPostTool,
  postizUploadImageTool,
  postflareUploadImageTool,
];
