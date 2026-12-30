---
name: Postflare Publishing
description: Placeholder for the Postflare publishing workflow. The Postflare MCP tool names, auth and upload contract are not yet verified; do not guess them.
metadata:
  opencode/autoinvoke: true
---

# Postflare Publishing

This is a placeholder until the Postflare MCP server's tool names, authentication and upload
contract are confirmed.

Do not invent tool names, request fields, auth headers or upload endpoints. Do not reuse
Postiz tool names or payloads for Postflare.

If Postflare MCP tools are configured, inspect the tools the server actually exposes and
confirm the posting and image-upload sequence with the operator before publishing anything.
If no `postflare_*` tools are available, tell the user Postflare is not configured.

Until this skill records a verified contract, use `social-guidance` for the common rules:
plain text on social platforms, hosted URLs only in attachments, never a local path or
`data:` URI, and confirm before scheduling or publishing.
