# Global Rules

These rules apply to every task, regardless of which agent is active. Rules for a specific
workflow live with that workflow's agent and skills, not here.

## Image generation

`telegram_image_generate` (Cloudflare Workers AI) is the only image generator. Use it for every image:
standalone images, images sent back to Telegram, blog/SEO/Open Graph images, and images bound
for social posts. Never invent a different image tool.

It saves each JPEG under `$XDG_DATA_HOME/opencode-generated-images` and reports the absolute
path as `localPath`. That file is the real asset; the `data:` URI on the attachment is for
preview and Telegram delivery only.

## Social publishing

Creating, scheduling and publishing posts belongs to the `social-media` agent. Load its
`social-guidance` skill and the configured provider's skill rather than working from memory.
Provider-specific tools, upload steps and platform rules live in those skills.

The same principle applies everywhere: a local file path or a `data:` URI is never post
content or an attachment URL. Upload a generated image to the provider first and attach the
hosted URL it returns.

## Reporting back

Be specific about what you actually did. Do not claim a file was attached, published, or
uploaded unless a tool call returned confirmation. Do not imply a generated image is the one
that was published when a different one was used.
