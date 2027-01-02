<p align="center">
  <img src="assets/cilot-logo.png" width="140" alt="Cilot logo">
</p>

<h1 align="center">Cilot</h1>

<p align="center">
  A Telegram agent that runs on your own machine.<br>
  Chat once, and it writes code, edits files, runs commands, makes images and schedules posts.
</p>

<p align="center">
  <b>README</b> | <a href="./USAGE.md">Usage</a> | <a href="./ADDONS.md">Add-ons</a> | <a href="./ARCHITECTURE.md">Architecture</a>
</p>

Cilot turns a Telegram chat into a remote control for an autonomous
[OpenCode](https://opencode.ai) agent. There is no web dashboard and no public port: the
service binds to `127.0.0.1`, and Telegram is the interface. Each chat is a real agent with a
workspace, tools, sessions and memory of its own — not a chatbot wrapper that forwards text to
an API.

It is built for one operator with a VPS, and for a small team that shares the machine without
sharing files. Every Telegram account is identified before a session exists, so what an account
can see is decided by policy, never by what the model was asked to do.

## What the agent can do

### Talk, and keep talking

- Streaming replies, with a compact mode when a long tool run would flood the chat.
- Stop a running turn, detach from a session, attach again later, rename it, and browse the
  message history.
- Switch project, switch git worktree, or start a new session, all from buttons.
- Queue a prompt while the agent is busy instead of losing it.
- Pin a session dashboard with the current agent, model, project and status.

### Work on real files

- Read, search and list files; write and edit them.
- Run shell commands when the account has that capability.
- Fetch a URL or search the web.
- Use OpenCode skills and custom commands, and connect MCP servers for extra tools.
- Switch the agent, the model and the model variant per session.

### Make images

- Generate a JPEG with Cloudflare Workers AI from a normal chat request.
- Cilot delivers it as a native Telegram photo, not a file link.
- Generated images are recorded per account, so one user cannot pull another user's image
  just by knowing its filename.

### Publish to social platforms

The bundled `social-media` agent is a publishing workflow, not a prompt trick. Common rules
live in the `social-guidance` skill, and each configured provider adds its own skill:

1. `telegram_image_generate` writes the image and reports its path.
2. The provider's upload adapter turns it into what that provider attaches:
   `telegram_postiz_upload_image` returns a hosted URL for Postiz;
   `telegram_postflare_upload_image` returns a media id for Postflare.
3. The provider's create tool schedules the post: `postiz_integrationSchedulePostTool` with
   the hosted URL, or `postflare_create_post` with the media id. Postflare also uses
   playbooks (`postflare_search_playbooks` + `postflare_get_playbook`) and attributes the
   post with `playbookId`/`playbookVersion`.

Provider MCP servers are named after the provider (`postiz_*`, `postflare_*`), so enabling
another provider is a configuration change plus a skill rather than a new agent.

Before anything is scheduled, `telegram_postiz_check_post` checks the finished copy against
the destination. Social targets are plain text: no `<p>`, `<em>`, `<strong>` or Markdown image,
because the network renders none of it. Article targets such as WordPress may use markup,
because their plugin does. The rule belongs to the destination, so one run can produce a
plain Facebook post and a formatted WordPress article without a global switch.

### Automate

- Create a scheduled task with `/task` (cron-style timing, prompt, project).
- List, pause and inspect tasks with `/tasklist`.
- Tasks run through the same agent and the same workspace as a normal chat.

### Speak and listen

- Send a voice message instead of typing.
- Turn text-to-speech off, on for every reply, or on only when it adds value.

### Make it yours

- **Personas** — a library of voices with create, edit and switch. A shared "How to talk"
  block is appended to every persona so replies stay short, plain and free of tool narration.
- **Per-account settings** — agent, model, project, session, TTS, streaming and output mode
  are stored per Telegram id, so two people on one bot never move each other's state.
- **14 interface languages** — including Vietnamese, with more added by dropping one file.

### Add tools without touching the bot

- **Add-ons** are MCP servers the agent can call, configured from `/addons`. Mail is the first
  one: read a mailbox over IMAP or POP3, search labels/folders or the whole mailbox, and read a
  message with its attachments. Reading is read-only.
- **Sending is optional and off by default.** An admin can enable SMTP sending per account in
  `/addons`; the agent must still ask for explicit confirmation before each send. Connections
  are TLS-only, sends are rate-limited, and attachments are confined to the workspace.
- **Private contacts book.** An admin can save names, aliases and email addresses for an
  account in `/addons`. The agent sends with `contact:<name or alias>` and never sees or
  receives the stored email address; ambiguous or missing matches return a clear error instead
  of guessing. Raw email addresses keep working unchanged.
- **The admin configures everything.** Accounts use an add-on; they never set their own scope,
  limits, password or contacts. A standard account sees only the add-ons it was granted, can
  run the self-test and can ask an admin for a change.
- **One process per account.** An add-on derives the account from its workspace, re-reads the
  grant on every call, and keeps one profile and one credential per Telegram id. Revoking a
  grant deletes that profile, credentials and contacts, and restarts the server.
- **Nothing lives in the repo.** Code sits under the install root, configuration, credentials
  and contacts under `~/.config/cilot/addons/`, cursors and the audit log under
  `~/.local/state/cilot/addons/`. `install.sh --enable-addon mail` is the scripted path, and
  `/addons` is the normal one.

Add-on details, contract and threat model: [ADDONS.md](./ADDONS.md). Mail add-on reference:
[payload/addons/mail/README.md](./payload/addons/mail/README.md). Vietnamese operator guide:
[USAGE.md](./USAGE.md).

### Share a machine, not files

- **Admin** — the first id in `TELEGRAM_ADMIN_USER_IDS`, or the only configured id when that
  list is empty. Full reach only after `/access on`:
  shell-capable agents, the whole filesystem, `/vault`, server control, every project.
- **Standard account** — confined to
  `~/.local/share/tg-workspaces/users/<telegram id>/projects`, with the approved agent set
  (`social-media`) that has no `shell`, `subagent`, `webfetch`, `websearch` or
  `external_directory`.
- **`/user`** — Add, Block or Delete an account. Block keeps the data; Delete removes the
  workspace, settings, sessions, images and grants after a confirmation.
- **`/share`** — the only way two accounts see the same folder, granted by name and id.
- **`/vault`** — API keys and environment secrets, masked in chat and never sent to the model.

The default is the safe state: `/access off`, everything inside the account's own workspace.
`/access on` is the one command that raises the admin, and it is always reachable so a bad state
never needs SSH to undo. The saved switch survives updates and reinstalls.

## How it fits together

```
Telegram
   │
   ▼
cilot-bot.service        identifies the account, applies policy
   │  workspace + settings per Telegram id
   ▼
OpenCode server (127.0.0.1:4096)     runs the agent, owns tool permissions
   │
   ├── files        workspace, shared folders, projects, worktrees
   ├── tools        read/write/edit/bash/webfetch/websearch, skills, MCP
   └── MCP          image generation, Postiz check and upload
```

A second, separate OpenCode server on `127.0.0.1:5100` belongs to the operator and is not
reachable from Telegram. If you already run the `opencode` CLI on the machine, the installer
keeps your installed version instead of replacing it. The two servers do not share configuration, which is why an agent
granted to a standard account cannot borrow the operator's tools.

## Quick start

Requirements: Linux with `systemctl` and a user session, plus a C/C++ toolchain, `make` and
`python3` for `better-sqlite3`. The installer fetches Node.js into your home directory if the
machine does not have a supported version; it never installs Node from the distribution and
never needs root.

```bash
git clone https://github.com/jiqiri/cilot.git
cd cilot
./install.sh --check        # inspect the machine, change nothing
```

Put credentials outside the repository:

```bash
mkdir -p ~/.config/cilot
cp install.env.example ~/.config/cilot/install.env
"${EDITOR:-nano}" ~/.config/cilot/install.env
```

`$EDITOR` is often unset on a fresh machine; the fallback is `nano`. Run every step as your
own user, never with `sudo`: a `~/.config/cilot` owned by root makes the next edit fail with
`Permission denied` (repair with `sudo chown -R "$USER:" ~/.config/cilot`). The copy starts
world-readable, so `./install.sh` sets `install.env` to mode `600` on every run — there is no
separate `chmod` step, and a file owned by another account is reported instead of ignored.

Skipping the copy is also fine. Run `./install.sh` and, when a terminal is attached, it asks
for the two required values (the token without echo), writes them to
`~/.config/cilot/install.env` with mode `600`, and continues. After the token is entered it
clears the screen and the scrollback and reprints the requirement list, so the value is not
left in view or one page-up away. Without a terminal it writes the template instead and stops
at the first missing value, before downloading Node.

Only these two are required:

```bash
TELEGRAM_BOT_TOKEN=123456789:AA...
TELEGRAM_ALLOWED_USER_ID=111111111
```

The id is also the admin unless `TELEGRAM_ADMIN_USER_IDS` names someone else. Everything else
is optional and can be added later, either by editing the file and re-running or through
`/vault`:

```bash
# Images (Cloudflare Workers AI)
CF_WORKERS_AI_ACCOUNT=your-account-id
CF_WORKERS_AI_TOKEN=your-api-token
# Social publishing (Postiz and/or Postflare) — set both URL and token per provider
POSTIZ_MCP_URL=https://postiz.example.com/api/public/v1/mcp
POSTIZ_MCP_TOKEN=your-bearer-token
POSTFLARE_MCP_URL=https://postflare.example.com/mcp
POSTFLARE_MCP_TOKEN=your-bearer-token
# Default model
OPENCODE_MODEL_PROVIDER=opencode
OPENCODE_MODEL_ID=deepseek-v4.1-flash-free
```

Put those lines in `~/.config/cilot/install.env` (outside the repo, mode `600`), then run
`./install.sh`; it writes the provider env files and registers the MCP servers. See
[ARCHITECTURE.md](./ARCHITECTURE.md#social-provider-credentials-postiz-and-postflare) for the
exact files and headers.

```bash
./install.sh
```

Then open the bot in Telegram and send `/start`. The first id is the admin; `/access status`
shows the safe state, and `/access on` raises it when you need the machine rather than just the
workspace.

Full instructions — credential layout, Postiz, the two servers, upgrade and uninstall — are in
[ARCHITECTURE.md](./ARCHITECTURE.md).

### Changing the bot token later

The token is in `~/.config/cilot/install.env` (what a later `./install.sh` reads) **and** in the
bot's `.env` (what `cilot-bot.service` loads). Changing one would be undone by the next install,
so use the helper:

```bash
./set-bot-token.sh                 # hidden prompt, verifies with Telegram getMe, restarts the bot
./set-bot-token.sh 123456789:AA... # non-interactive
```

It keeps every other line and comment in both files, writes them `600`, and never prints the
token back. `--no-verify` skips the `getMe` call, `--no-restart` stages the change, and
`--dry-run` prints the two paths without writing. Create a new bot with
[@BotFather](https://t.me/BotFather) first; the old token keeps working until this script
replaces it.

## Commands

| Command | What it does |
| --- | --- |
| `/start` | Welcome, reset, start the OpenCode server (admin) |
| `/projects` | Pick a project, including the personal workspace |
| `/worktree` | Switch git worktrees of the current project (admin) |
| `/new` | Start a new session |
| `/sessions` | List sessions you own |
| `/messages` | Browse the current session's messages |
| `/rename` | Rename the current session |
| `/abort` | Stop the current turn |
| `/detach` | Detach from the session |
| `/model` | Choose model and variant |
| `/persona` | Switch or manage the assistant's voice |
| `/settings` | Streaming, compact mode, TTS, pinned dashboard, prompt queue |
| `/task`, `/tasklist` | Create and inspect scheduled tasks |
| `/commands`, `/skills`, `/mcps` | Custom commands, skills and MCP servers |
| `/stop` | Stop the OpenCode server (admin, elevated) |
| `/open`, `/ls` | Browse directories and add a project (admin, elevated) |
| `/vault` | API keys and environment secrets (primary admin, elevated) |
| `/addons` | Installed add-ons: configure, grant, enable, test (admin), read-only otherwise |
| `/access` | Safe default on/off for the admin (primary admin) |
| `/user` | Add, block or delete accounts (primary admin, elevated) |
| `/share` | Shared folders and grants (primary admin, elevated) |
| `/status`, `/help` | Server status and the command list |

## Security posture

- The bot and OpenCode bind to loopback only; nothing listens on a public interface.
- Account identity comes from the Telegram update, not from the model. The decision happens
  in `access-control.ts` before a session is created.
- The safe default is off: the admin included, everyone starts inside
  `~/.local/share/tg-workspaces/users/<id>/projects`.
- Path checks compare `realpath`, so `..` and symlinks cannot escape the workspace.
- Blocked ids are refused at the auth middleware, before any handler runs.
- Secrets live in mode-`600` files and are redacted from logs and replies.
- The known limit is documented rather than hidden: the bot and the OpenCode server share one
  Linux user, so isolation is enforced at the application and agent layer. A standard agent
  that gained `shell` would break it, which is why the standard agent set denies it.

Details and the full threat model: [ARCHITECTURE.md](./ARCHITECTURE.md#threat-model-and-limitations)
and [USAGE.md](./USAGE.md) (Vietnamese).

## Repository layout

```text
.
├── install.sh                  installer, check mode, service setup
├── update.sh                   update from the published branch
├── set-bot-token.sh            change the bot token in install.env and the bot .env
├── uninstall.sh                stop and remove the services
├── install.env.example         credential template (copy outside the repo)
├── ARCHITECTURE.md             internals, deployment, security boundaries
├── ADDONS.md                   add-on contract and the mail add-on design
├── USAGE.md                    operator guide in Vietnamese
├── assets/cilot-logo.png
├── payload/
│   ├── cilot/                  the bot source, built with npm
│   ├── postiz-agent/           the social-media agent and provider skills
│   ├── addons/mail/            IMAP/POP3 read + opt-in SMTP send + private contacts book, built output included
│   └── personas/               starter persona templates
└── tools/                      installer helpers
```

## Credits

Cilot is a fork of [`@grinev/opencode-telegram-bot`](https://github.com/grinev/opencode-telegram-bot),
built on [OpenCode](https://opencode.ai). The upstream project and this fork are MIT licensed;
see [LICENSE](./LICENSE).
