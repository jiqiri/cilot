---
name: Postflare Publishing
description: Create, schedule and manage posts through the Postflare MCP server. Covers playbooks, account and platform discovery, media upload, media ids, create_post payloads, scheduling confirmation and analytics.
metadata:
  opencode/autoinvoke: true
---

Read this before creating or managing a Postflare post. The common destination-formatting and
publishing rules are in `social-guidance`; this skill holds the Postflare contract.

The `postflare_*` tools come from the Postflare MCP server. If no `postflare_*` tools are
available, tell the user Postflare is not configured instead of guessing.

## Tool roles

- `telegram_image_generate` — Cloudflare Workers AI. Generates the JPEG and saves it to
  disk. Returns the absolute `localPath`; it is the only image generator.
- `telegram_postflare_upload_image` — uploads a local file this session generated to the
  Postflare workspace media library and returns a media id. Use it for images from
  `telegram_image_generate`.
- `postflare_list_accounts` — list connected accounts with their ids and status. Optional
  filters: `group` (group id or name, or `"none"`) and `platform`.
- `postflare_list_account_groups` — list account groups (brands/projects).
- `postflare_list_platforms` — list platform capabilities: max length, media limits,
  threads and per-post settings fields with help text. Read the limits before writing.
- `postflare_get_account_options` — load choices for a dynamic settings field on an account
  (for example Pinterest boards, subreddits, Discord channels). Pass `accountId`, `key`, and
  the account's current `settings` if the field depends on them.
- `postflare_search_playbooks` — find a writing recipe by text, platform, goal and format.
- `postflare_get_playbook` — fetch the full recipe and target accounts for a playbook id.
- `postflare_upload_media_from_url` — import an image or video that already lives at a
  public URL. Returns a media id.
- `postflare_create_upload_link` / `postflare_get_upload_link` — hand a file from the user's
  device or chat to Postflare without a public URL.
- `postflare_create_post` — create a draft, scheduled post or immediate publish.
- `postflare_update_post` — edit a draft, scheduled or failed post.
- `postflare_list_posts` / `postflare_get_post` — inspect posts and their publishing log.
- `postflare_cancel_post`, `postflare_retry_post`, `postflare_resolve_post`,
  `postflare_delete_post` — manage existing posts.
- `postflare_list_media`, `postflare_get_media_status`, `postflare_gc_media` — inspect the
  media library and clean published files.
- `postflare_get_analytics_summary`, `postflare_get_top_posts`,
  `postflare_get_post_metrics`, `postflare_refresh_metrics`, `postflare_get_playbook_stats`
  — read analytics.
- `postflare_list_apps`, `postflare_get_bio_link` — tracked App Store links when a post is
  about an app.

Never invent a tool name, account id, media id, playbook id or setting value. Look them up.

## Discovery and playbooks

1. `postflare_list_accounts` — confirm the target account exists and is connected. If the
   user named a group/brand, `postflare_list_account_groups` then
   `postflare_list_accounts({ group })` resolves it. Use the returned account ids, never a
   display name, in `accounts`.
2. `postflare_list_platforms` — read the target platform's character limit, media limits,
   thread support (`mediaNote` explains media role, e.g. YouTube thumbnail) and settings
   fields. If a setting is dynamic, call `postflare_get_account_options`.
3. `postflare_search_playbooks` — search with the platform, goal and format (and `q` for
   the topic), then `postflare_get_playbook` with the best `id` (and `accountId` when you
   already know it). Follow the recipe. Pass the playbook's `playbookId` and
   `playbookVersion` to `postflare_create_post` so the post is attributed. If no playbook
   fits, continue without attribution rather than inventing an id.

## Media contract

`create_post` takes `media` as an array of media **id** strings returned by the upload
tools. It never takes a local path, a `data:` URI or an arbitrary URL. Never fabricate an id.

- **Generated image (this machine):** `telegram_image_generate` -> take `localPath` ->
  `telegram_postflare_upload_image({ path })` -> take the media id. The tool uploads raw
  bytes to `POST <Postflare origin>/api/media` with the workspace bearer token and
  `X-Filename`; it only accepts files this session generated in the generated-images
  directory. A local path or `data:` URI must never be put in `media`.
- **Already on a public URL:** `postflare_upload_media_from_url({ url, filename?, alt? })`
  -> take the media id. Use this for media that already has a public URL you did not
  create; never use it for a locally generated file.
- **On the user's phone, chat or device:** `postflare_create_upload_link({ note?, expiresMinutes? })`
  -> returns a one-time `pageUrl` (default expiry 120 minutes). Send `pageUrl` to the user
  and ask them to upload there. After they confirm, call
  `postflare_get_upload_link({ id })` with the upload link id -> take the media ids. The
  link also exposes a `putUrl` for a client with network access to PUT raw bytes with
  `Content-Type` and `X-Filename` headers (max 90 MB per request); this agent has no shell
  or network tool, so use `pageUrl` here.
- **One image vs several:** pass all ids in the `media` array in the order they should
  appear. Check platform media limits with `list_platforms` first.

You may check whether a file was published with `postflare_get_media_status({ id })` before
deleting any local copy. Do not delete media from Postflare while a draft or scheduled post
still uses it.

## The create_post payload

```jsonc
{
  "scheduledAt": null,                 // null = draft; ISO date = schedule; "now" = publish now
  "content": "shared draft body",      // optional if every account overrides it
  "media": ["<media id>"],             // optional shared media ids
  "thread": [                          // optional shared thread entries
    { "content": "second post", "media": [] }
  ],
  "playbookId": "<id from get_playbook>",
  "playbookVersion": 1,
  "accounts": [
    {
      "accountId": "<id from list_accounts>",
      "content": "plain text for this account",   // overrides shared content
      "media": ["<media id>"],                    // overrides shared media
      "settings": { "key": "value" },             // per-account platform settings
      "thread": [ { "content": "reply", "media": [] } ] // overrides shared thread
    }
  ]
}
```

- `accounts` is required. One entry per destination account.
- Shared `content`, `media` and `thread` apply to every account; a per-account value
  overrides the shared one for that account. Put platform-specific `settings` on each
  `accounts[]` entry.
- A thread is the `thread` array, not one long `content` string. Each entry is a separate
  post in the thread; only send the entries you need.
- `content` is plain text for social networks: no `<p>`, `<em>`, `<strong>`, `<b>`, `<i>`,
  `<u>`, Markdown or HTML. Paragraphs are separated by a blank line. Respect the platform's
  max length from `list_platforms`.
- For multi-platform campaigns, write a separate `accounts[]` entry per platform/account
  when the wording, media or settings differ.
- Set `scheduledAt` to `null` unless the user asked to schedule or publish now. If they ask
  for a time, use an ISO date/time; confirm the timezone with the user if it is unclear.
  Confirm before changing a draft to `scheduledAt: "now"` or a schedule.
- For an App Store app, call `postflare_list_apps` and pass `appId` on `create_post`.
  Posts on clickable platforms get a tracked link; Instagram/TikTok captions are not
  clickable, so use `postflare_get_bio_link({ accountId, appId })` for their bio. Leave
  `autoLink` unset unless the user asks to override the workspace setting.

## Sequence

Text only:

```
postflare_list_accounts
  -> postflare_list_platforms (read limits and settings)
  -> postflare_search_playbooks -> postflare_get_playbook
  -> postflare_create_post (scheduledAt: null -> draft)
```

With a generated image:

```
postflare_list_accounts
  -> postflare_list_platforms
  -> postflare_search_playbooks -> postflare_get_playbook
  -> telegram_image_generate (dimensions + descriptive filename)
  -> telegram_postflare_upload_image (path -> media id)
  -> postflare_create_post (media: [media id], scheduledAt: null)
```

After creating, report the post id, the accounts, the status (`draft`, `scheduled`,
`published`, etc.), scheduled time if any, media ids and the playbook used. Say plainly if
any step failed.

## Editing and managing posts

- `postflare_list_posts` supports `from`, `to`, `status` (comma separated: `draft`,
  `scheduled`, `publishing`, `published`, `failed`, `cancelled`, `needs_check`) and
  `accountId`.
- `postflare_get_post` returns the post with its publishing log and, for app posts, the
  tracked link campaign.
- `postflare_update_post` edits a draft, scheduled or failed post. `scheduledAt` accepts an
  ISO date, `"now"` or `null` (draft). Remember to re-check media ids and platform limits.
- `postflare_cancel_post` cancels a scheduled post.
- `postflare_retry_post` retries a failed post now.
- `postflare_resolve_post` resolves a `needs_check` post. `needs_check` means the platform
  may or may not have accepted the post, and it is never retried automatically. Ask the
  user to check the profile before calling it: `published: true` marks it published
  (optionally with the live `url`); `published: false` publishes it again now and
  duplicates the post if the platform did accept the first attempt.
- `postflare_delete_post` deletes the post from Postflare only; it does not delete it from
  the social platform.

## Analytics

- `postflare_get_analytics_summary` — totals, change vs previous period, per platform,
  per account and follower growth for posts published in a range. `from`/`to` accept ISO
  dates or relative values such as `"7d"`, `"30d"`, `"12h"`.
- `postflare_get_top_posts` — best published posts in a range, sorted by views,
  engagements, engagement rate, publish time, or app clicks/installs/proceeds.
- `postflare_get_post_metrics` — latest metrics and time series for one published post.
- `postflare_refresh_metrics` — collect now for one post (`postId`) or an account
  (`accountId`). Repeated refreshes within a minute return stored values.
- `postflare_get_playbook_stats` — which playbooks performed best in this workspace, with
  confidence labels (correlational, not causal).

App install and proceeds data comes from Apple App Analytics via Revflare and has a 2-3
day delay, so small numbers may be zero while collection catches up.
