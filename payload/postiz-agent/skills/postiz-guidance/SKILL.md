---
name: Postiz Publishing
description: Create and schedule posts through the Postiz MCP server. Covers the generate-upload-attach sequence, integrationSchema, check_post, payload shape, platform formatting and WordPress specifics.
metadata:
  opencode/autoinvoke: true
---

Read this before creating a Postiz post. The common destination-formatting and publishing
rules are in `social-guidance`; this skill holds the Postiz contract.

## Tool roles

- `telegram_image_generate` — Cloudflare Workers AI. Generates the JPEG and saves it to disk.
  Returns the absolute `localPath` and is the only image generator to use.
- `telegram_postiz_upload_image` — uploads a local file to the Postiz media library and
  returns a hosted `path`. This is how a generated image becomes attachable.
- `telegram_postiz_check_post` — checks a finished Postiz `content` value for HTML tags,
  Markdown images, overlapping formatting and length against the platform rule.
- `postiz_integrationList` — enumerate the channels you can post to.
- `postiz_integrationSchema` — required. Returns the `settings` keys, character limits,
  platform rules and trigger tools for that platform. Always call before scheduling.
- `postiz_integrationSchedulePostTool` — creates the post.
- `postiz_groupList` — resolves a customer/group when the user names one.
- `postiz_triggerTool` — runs a provider lookup such as `postTypes`, `categoriesList` or
  `tagsList`.
- `postiz_uploadFromUrlTool` — only for images that already live at a public URL you did not
  create. Never use it for a locally generated file.
- `postiz_generateImageTool` — unusable on this instance. It needs an AI provider key
  configured in Postiz and returns HTTP 500 without one. Never plan a workflow around it.

## The attachment contract

`postiz_integrationSchedulePostTool` takes `postsAndComments[].attachments` as an array of
hosted URL strings. `telegram_image_generate` produces a local file, not a URL, and the
Postiz MCP surface only exposes `uploadFromUrlTool(url)`, which makes Postiz fetch a public
URL itself. A locally generated file has no public URL and there is no inbound port, so it
must go through `telegram_postiz_upload_image`.

The Postiz MCP surface exposes exactly eleven tools, and the only upload among them is
`uploadFromUrlTool(url)`. It rejects private addresses, localhost and anything not publicly
resolvable over HTTPS. There is no MCP tool that accepts raw bytes or a local path, so the
upload goes through the Postiz public API instead; that is what
`telegram_postiz_upload_image` does. It returns a public `https://` URL, so
`postiz_uploadFromUrlTool` is not needed and would be wrong here.

Never put a local path or a `data:` URI into `attachments`. Never invent an integration id,
setting value or attachment URL. Look them up.

## Sequence

```
postiz_integrationList
  -> postiz_integrationSchema(platform, isPremium)
  -> postiz_integrationSchedulePostTool   (text only, no image)
```

With an image:

```
postiz_integrationList
  -> postiz_integrationSchema(platform, isPremium)
  -> telegram_image_generate
  -> telegram_postiz_upload_image
  -> postiz_integrationSchedulePostTool
```

`postiz_integrationSchema` is not optional. Without it you are guessing at `settings` keys
and character limits.

## Common workflow

1. `postiz_integrationList` — confirm the target channel exists.
2. `postiz_integrationSchema` with the platform and the account's premium status. Respect
   `maxLength` and the returned `rules`.
3. Draft the copy using the destination rule from `social-guidance`:
   - Social network copy is plain text with no markup at all.
   - An article target such as WordPress may use `<p>` per paragraph, plus `<h1>`-`<h3>`,
     `<strong>`, `<u>`, `<ul>`, `<li>`. Never `<u>` and `<strong>` on the same text.
   `telegram_postiz_check_post` applies this policy and tells you which one the target uses.
4. If the post needs an image: `telegram_image_generate` with the right dimensions, take
   `localPath`, then `telegram_postiz_upload_image` with that path and take the hosted `path`.
5. Fill `settings` from the `integrationSchema` result, preferring ids over labels.
6. Run `telegram_postiz_check_post` on the finished `content` of every entry in
   `postsAndComments`, including comments, with the platform and the `maxLength` from step 2.
   Fix anything it reports and run it again. This step is not optional and a failure is not
   something to schedule past. Do not schedule a post it has marked as failed.
7. Call `postiz_integrationSchedulePostTool` with `type: "draft"` unless the user asked to
   publish now. Confirm the draft before switching to `"schedule"` or `"now"`.
8. Report the `postId`, the channel and the Postiz `path` of anything attached.

## Payload checklist

```jsonc
{
  "socialPost": [{
    "integrationId": "<id from integrationList>",
    "isPremium": false,
    "date": "<UTC ISO 8601>",
    "type": "draft",              // only "now"/"schedule" on explicit instruction
    "shortLink": false,
    "settings": [{ "key": "<from integrationSchema>", "value": "<id preferred over label>" }],
    "postsAndComments": [
      { "content": "plain text body, blank line between paragraphs", "attachments": ["<path>"] },
      { "content": "first comment, also plain text", "attachments": [] }
    ]
  }]
}
```

- First `postsAndComments` entry is the post. Every entry after it is a comment.
- Only send the entries you need.
- `attachments` entries must be the `path` string returned by `telegram_postiz_upload_image`.
- `content` is plain text for a social platform. No tags: not `<p>`, and not `<em>`,
  `<strong>`, `<b>`, `<i>` or `<u>` used to stress a word. Paragraphs are separated by a
  blank line. A social network renders none of that markup, so the tag is either stripped or
  shown to the reader.
- `content` for an article target such as WordPress may use `<p>` per paragraph, plus
  `<h1>`-`<h3>`, `<strong>`, `<u>`, `<ul>`, `<li>`. That is the site's image-in-paragraph
  rule, not a general licence to use markup.
- Run `telegram_postiz_check_post` on the finished `content` of every entry, including
  comments, with the platform and `maxLength`, before scheduling.

## Images by platform

Pass dimensions explicitly.

- LinkedIn `1200x627`, X `1200x675`, Facebook/OG/blog `1200x630`
- Instagram square `1080x1080`, feed `1080x1350`, Story/Reel `1080x1920`
- TikTok `1080x1920`, YouTube thumbnail `1280x720`, Pinterest `1000x1500`

Always give `telegram_image_generate` a descriptive lowercase hyphenated filename.

## WordPress

The WordPress channel uses the same tools. Do not call the site's API directly.

To place an image inside an article, put the **plain hosted image URL on a line of its own**,
surrounded by blank lines. A plugin on the site turns that URL into a rendered image with its
caption. For a WordPress article, each piece goes in its own `<p>`:

```text
Paragraph before the image.

https://host.example/path/to/image.jpg

Paragraph after the image.
```

In `html` mode the same thing needs each piece in its own `<p>`, which is the only reason to
turn markup on:

```html
<p>Paragraph before the image.</p>
<p>https://host.example/path/to/image.jpg</p>
<p>Paragraph after the image.</p>
```

1. Generate with `telegram_image_generate`, then upload with `telegram_postiz_upload_image`.
   Only that hosted URL may appear in the content.
2. One image URL per paragraph, alone in that paragraph.
3. Never write `<img>`, `<figure>`, `<figcaption>`, Markdown image syntax or an HTML comment
   carrying a URL.
4. The featured image is separate: set `settings.main_image` as an object with the media `id`
   and the hosted `path`. Postiz uploads it into the WordPress media library and sets it as
   the featured image. Featured images are not affected by the content rules above.
5. `settings.type` must be a real WordPress post type, and it is the **plural REST base**,
   not the singular name. Use `posts` for blog posts and `pages` for pages. Sending `post`
   builds `wp-json/wp/v2/post` and fails with HTTP 404 `rest_no_route`. The provider
   interpolates this value straight into the URL path, so there is no correction step.
   Discover valid values with the `postTypes` trigger tool; it returns `id` (the REST base)
   and `name`, and that `id` is exactly what belongs in `type`. `type` is required.
6. `categories` and `tags` are supported. Pass them as arrays of numeric IDs; Postiz forwards
   them to WordPress. Get real IDs from the `categoriesList` and `tagsList` trigger tools
   rather than guessing. Leave a key out entirely when you have no IDs for it.
7. `title` is required and must be at least 2 characters. `status` accepts `publish`,
   `draft`, `pending` or `private`; Postiz defaults to `publish` when it is absent, so set
   `draft` explicitly if the post is not ready.
8. After publishing, read the post back and confirm the image URLs are still in the stored
   content.
9. Avoid re-editing the post body in the Postiz web editor. That editor applies its own
   filtering, so a body edited there can lose the image URLs. If it has to be edited, re-check
   that every image URL is still present.

`settings.main_image.path` is fetched and re-uploaded to `wp-json/wp/v2/media` by the
provider, and the resulting media id becomes `featured_media`. The `id` field in
`main_image` is required by the schema but is not read by the provider; `alt` is not
forwarded either.

## Unavailable tools

`postiz_generateImageTool` is unusable on this instance. It requires an AI provider key
configured in Postiz settings and returns `500 AI generation failed` with an empty model.
Never plan a workflow around it.
