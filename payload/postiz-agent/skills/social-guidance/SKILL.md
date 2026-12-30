---
name: Social Guidance
description: Common workflow for creating and publishing social media posts across configured social MCP providers. Covers destination formatting, image handoff, draft confirmation and reporting.
metadata:
  opencode/autoinvoke: true
---

Read this before creating, drafting or scheduling a social post. Provider-specific tools,
upload contracts and platform quirks live in the provider skill (`postiz-guidance`,
`postflare-guidance`, ...). Load the provider skill for the provider you are using; this
skill only holds the workflow they share.

## Pick the provider first

1. Identify which social provider the task targets.
2. Load that provider's skill by ID and inspect the MCP tools actually available under its
   provider namespace. Never invent a tool name or payload field.
3. If the provider is not configured, or its skill is not installed, tell the user instead
   of guessing.

## Destination formatting

How much markup a post may carry is a property of where it is going, not a preference.

**A social network gets plain text. No markup at all.** Not `<p>`, not `<em>`, not
`<strong>`, not `<b>`, not `<i>`, not `<u>`. Paragraphs are separated by a blank line.

Do not use tags to stress a word. `This matters more than it looks` beats
`<em>This matters</em>`: a social network renders none of the markup, so the reader either
sees the tag or loses the emphasis entirely. Comments, titles and alt text are plain text for
the same reason.

**An article target such as WordPress may use markup**, because the site's plugin needs a
bare image URL inside its own paragraph. There, `<p>` per paragraph plus `<h1>`-`<h3>`,
`<strong>`, `<u>`, `<ul>`, `<li>` are fine. Never put `<u>` and `<strong>` on the same text.

The same run can produce a plain-text Facebook post and a `<p>`-formatted WordPress post
without any global setting changing.

## Images

`telegram_image_generate` (Cloudflare Workers AI) is the only image generator. Pass explicit
dimensions and a descriptive lowercase hyphenated filename, then use the provider skill's
upload step before attaching the result. A local path and a `data:` URI are not hosted URLs.
Never put either into an attachment field.

Useful dimensions:

- LinkedIn `1200x627`, X `1200x675`, Facebook/OG/blog `1200x630`
- Instagram square `1080x1080`, feed `1080x1350`, Story/Reel `1080x1920`
- TikTok `1080x1920`, YouTube thumbnail `1280x720`, Pinterest `1000x1500`

## Publishing safely

1. Confirm the target channel or account exists.
2. Read the provider schema or metadata that defines settings and character limits; do not
   guess.
3. Draft the copy using the destination formatting rule above.
4. Generate and upload any image before attaching it, using the provider skill's upload
   step and attachment field (hosted URL or media id, whichever that provider expects).
5. If the provider exposes a content checker, run it on the finished `content` of every post
   and comment, including comments, and fix what it reports before scheduling. Postiz exposes
   `telegram_postiz_check_post`; Postflare has no checker tool, so apply the formatting rule
   yourself and respect the max length from `postflare_list_platforms`.
6. Draft unless the user asked to publish now. Confirm before switching to schedule or
   immediate publish.
7. Report the post ID, channel, and hosted URLs or media ids of attachments, and say plainly
   if anything failed.

Do not claim a file was attached, published or uploaded unless a tool call returned
confirmation.
