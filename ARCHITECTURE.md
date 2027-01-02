[README](README.md) | [Usage](USAGE.md) | [Add-ons](ADDONS.md) | **Architecture**

# Cilot — architecture and deployment

This is the technical reference for Cilot: what the installer puts on the machine, why there
are two OpenCode servers, how an account is identified and confined, and where every security
boundary is enforced. It is the long-form companion to the [README](./README.md), which
describes what the agent does rather than how it is built.

A Linux user-level installer for:

- OpenCode V2 (`2.0.11` on a fresh install; an existing CLI is kept) on `127.0.0.1:5100`
- An isolated OpenCode `2.2.5` server for the Cilot agent on `127.0.0.1:4096`
- The Cilot agent source (`payload/cilot`), built with npm
- The Telegram tools (`image_generate`, `postiz_check_post`, `postiz_upload_image`,
  `postflare_upload_image`) served by the bot's own local MCP server, plus a Cloudflare
  Workers AI `image_generate` plugin
  for the main OpenCode server
- User systemd services for OpenCode and the Cilot agent

The installer does not require root. It installs into the current user's home directory and enables user
services. Root, or passwordless `sudo`, is only needed to install `curl` and `tar` when the machine is
missing them.

Cilot 1.0.0 renamed the deployment, not just the product name. See [Naming](#naming).

## Documentation

- [README.md](./README.md) — what Cilot is and what the agent can do.
- [USAGE.md](./USAGE.md) — the operator guide in Vietnamese: roles, on-disk layout, `/access`,
  `/share`, `/addons` and mail contacts, where isolation is enforced, and the known limits.
- [ADDONS.md](./ADDONS.md) — the add-on contract: MCP process model, identity, grants,
  `/addons`, and the reference mail add-on (IMAP/POP3, opt-in SMTP sending, private contacts).

## Naming

Version 1.0.0 renames every identifier an operator can see or type. There is no
compatibility layer and no in-place upgrade from 0.x.

| 0.x | 1.0.0 |
| --- | --- |
| `opencode-telegram-bot.service` | `cilot-bot.service` |
| `opencode-telegram-server.service` | `cilot-server.service` |
| `~/.local/share/opencode-telegram-installer` | `~/.local/share/cilot` |
| `~/.local/share/opencode-telegram-installer/opencode-telegram-bot` | `~/.local/share/cilot/bot` |
| `~/.config/opencode-telegram-installer/install.env` | `~/.config/cilot/install.env` |
| `~/.config/opencode-telegram-server` | `~/.config/cilot` |
| `~/.local/share/opencode-telegram-server` | `~/.local/share/cilot/opencode` |
| `~/.local/state/opencode-telegram-server` | `~/.local/state/cilot/opencode` |
| `~/.cache/opencode-telegram-server` | `~/.cache/cilot/opencode` |
| `~/.opencode-telegram/bin` | `~/.local/share/cilot/bin` |
| `opencode-telegram` CLI | `cilot` |
| `OPENCODE_TELEGRAM_*` environment variables | `CILOT_*` |
| `opencode-telegram-server.env` | `server.env` |
| `payload/opencode-telegram-bot` | `payload/cilot` |

A 0.x installation is deprecated, not migrated. Its `update.sh` looks for the old archive and
payload layout, so it cannot move itself forward; the old units keep running until they are
removed. To adopt 1.0.0, uninstall the old stack with the old `uninstall.sh`, then install
again. The parts worth carrying over are data, not code:

- `~/.local/share/tg-workspaces/users/<telegram id>` — workspaces and shared folders
- `settings.json`, `users.json`, `user-access.json`, `shared-folders.json` — the bot's state
  files, which live in the bot source directory (inside `~/.local/share/cilot/bot` on an
  installed machine)
- `.env` on a source-mode install

Only the package metadata keeps the upstream name: attribution texts and the licence refer to
`@grinev/opencode-telegram-bot`, because Cilot is a fork, not a rewrite. The bot's own
package is `cilot` and its binary is `cilot`.

## Requirements

Linux with `systemctl` and a user session. That is the whole list.

Check a machine before installing anything:

```bash
./install.sh --check
```

It reports the account, each required tool, the native toolchain, the user systemd session and
whether sudo works, without modifying the machine. Useful on a locked-down host where you need
to know in advance whether the install can complete.

## If you cannot install system packages

**A native C/C++ toolchain is mandatory, and there is no unprivileged workaround.**

`better-sqlite3` is a hard dependency of the bot. Its current release ships no prebuilt
binaries — the `v13.0.1` GitHub release has zero binary assets, and the package has no
`prebuild-install` dependency. Its install script is literally `node-gyp rebuild`, so `npm ci`
compiles it from source. The bot imports it with a static top-level import, so a missing
binding crashes the process at startup rather than degrading. `npm ci --ignore-scripts` is
therefore not a way out.

If your account is not in the `sudoers` file, one of these has to happen:

| Option | Command |
| --- | --- |
| An administrator installs it | `sudo apt-get install -y build-essential python3` |
| Start from an image that has a compiler | Debian, Ubuntu, Fedora and Arch images normally do |
| Build on a machine that has one | Install there, then copy the finished tree |

The installer will not try to download a compiler into your account. Dropping a private
toolchain into `$HOME` to route around a machine policy is not something it should do on its
own; if you need that, `zig` works as a drop-in `cc` and `c++`, and you would still need
`make` and `python3`.

The full list per distribution, and why each is needed, is in the error the installer prints
when it detects the problem.

The installer installs what it can:

- `curl` and `tar` come from your package manager if missing. Without `curl` it falls back to
  `wget` to bootstrap the rest, and only fails outright if neither can be obtained.
- **A C/C++ toolchain, `make` and `python3`** are installed the same way if absent. The bot
  depends on `better-sqlite3`, whose install script is exactly `node-gyp rebuild` with no
  prebuilt-binary fallback, so `npm ci` cannot complete without them.
- **Node.js is downloaded from nodejs.org into `~/.local/share/cilot/bin`**
  when the machine has no Node, or has one older than the `^22.14.0 || ^23.6.0 || >=24` engine
  the bot declares.

Node is deliberately *not* installed from the distribution. Debian 12 ships Node 18 and Ubuntu
22.04 ships Node 12, so `apt install npm` would usually succeed and then fail much later with a
confusing TypeScript build error. The tarball needs no root, does not modify the system, and
matches how the OpenCode binaries are already installed. Override the version with
`NODE_VERSION=24.1.0 ./install.sh`.

Run the installer as your normal user, never as `sudo ./install.sh`. Everything installs into
your own home and registers *user* systemd services; under sudo, `HOME` becomes `/root` and the
units would belong to the wrong account. The installer refuses to run as root and says so.

Package installs are the only step that needs privilege, and they use `sudo -n`. So:

| Situation | What happens |
| --- | --- |
| Passwordless sudo works | Packages install automatically, no prompt. |
| sudo needs a password | `sudo -n` fails immediately, the installer prints the exact command to run, and stops. It never blocks on an invisible prompt. |
| No sudo at all | Same: instructions are printed. |

To check which case you are in:

```bash
sudo -n true && echo "passwordless sudo works" || echo "sudo needs a password"
```

If it needs a password, install the two sets yourself and re-run the installer normally:

```bash
sudo apt-get install -y curl tar ca-certificates openssl build-essential python3
./install.sh
```

- Linux with `systemd --user`
- `bash`, `curl`, `tar`, `npm`, `node`, and `openssl`
- Node.js `22.14+`
- A Telegram bot token
- Your Telegram numeric user ID
- A Cloudflare account ID and an API token with Workers AI permission
- Optional Postiz and/or Postflare MCP URL and bearer token

## Usage

1. Download this repository, or download only `install.sh`; when the local `payload/` directory is absent, the script downloads the matching repository payload automatically.
2. Put your credentials in `install.env`, created outside the repository at `~/.config/cilot/install.env`. A fresh install can ask for the two required values when a terminal is attached, or write the file with placeholders and mode `600` and stop at the first missing value before downloading Node; fill it in and run again. The token is read without echo, then the screen and scrollback are cleared and the requirement list reprinted, so it cannot be read from the terminal afterwards. You can also create it first:

```bash
mkdir -p ~/.config/cilot
cp install.env.example ~/.config/cilot/install.env
"${EDITOR:-nano}" ~/.config/cilot/install.env
```

Run these as your own user, not through `sudo`. If `$EDITOR` is empty, the shell treats the
path as a command and reports `Permission denied`; the fallback above avoids that. `sudo` is
worse: root-owned files under `~/.config/cilot` cannot be edited or overwritten by later
installs, and `sudo chown -R "$USER:" ~/.config/cilot` is the repair.

`cp` preserves the example's `0644`, so the installer does not rely on the operator to run
`chmod`: it sets the settings file it reads to `0600` on every run, and warns with the exact
`chown` when the file belongs to another account.

Only two values are required. The id is also the admin when `TELEGRAM_ADMIN_USER_IDS` is not
set, so a single-account install is not silently demoted to a standard account:

```bash
TELEGRAM_BOT_TOKEN=123456789:AA...
TELEGRAM_ALLOWED_USER_ID=111111111
```

Add these for image generation (Cloudflare Workers AI), or set the same names later through
`/vault`:

```bash
CF_WORKERS_AI_ACCOUNT=your-account-id
CF_WORKERS_AI_TOKEN=your-api-token
```

Add these too if you use the optional Postiz and/or Postflare MCP servers:

```bash
POSTIZ_MCP_URL=https://postiz.example.com/api/public/v1/mcp
POSTIZ_MCP_TOKEN=your-bearer-token
POSTFLARE_MCP_URL=https://postflare.example.com/mcp
POSTFLARE_MCP_TOKEN=your-bearer-token
```

Replace each `*_MCP_URL` with an absolute `http://` or `https://` endpoint and set the matching token. The two providers are configured independently: when both values for a provider are set, the installer adds its provider-named MCP server to both OpenCode configurations, loads the token from a mode-`600` environment file, and installs that provider's skill. Leave both values empty to skip a provider; setting only one is rejected.

Editing `install.sh` itself still works and is still checked by the installer, but it is the reason `git pull` used to conflict with your credentials. See [Settings and credentials](#settings-and-credentials) to change where they are read from.

The model defaults are:

```bash
OPENCODE_MODEL_PROVIDER="opencode"
OPENCODE_MODEL_ID="deepseek-v4.1-flash-free"
```

3. Run:

```bash
./install.sh
```

The script writes the settings file before the expensive steps and validates it before downloading Node, so a missing or malformed value fails early with the file path. Secrets are written with mode `600` and are not printed; a token typed at the prompt never reaches a command line. It does not create a public listener; both OpenCode servers bind to `127.0.0.1`.

## Settings and credentials

Credentials are read from a file, not from `install.sh`, and the file lives **outside the repository**, at `~/.config/cilot/install.env`.

Outside matters because the repository is disposable. Re-cloning into a new directory is the normal way to pick up a fix, and anything stored inside the checkout is destroyed by that. A file inside the repo also means `git pull` can conflict with your own tokens.

Looked for in this order, first match wins:

1. the environment, so `TELEGRAM_BOT_TOKEN=... ./install.sh` overrides the file
2. `--env-file PATH`, or the `INSTALL_ENV_FILE` environment variable
3. `~/.config/cilot/install.env`
4. `./install.env`, if you keep it in the checkout
5. the placeholders at the top of `install.sh`, which then fail and name the value that is missing

The file is plain `KEY=value` lines and is sourced, so quotes and spaces work. The installer creates it with mode `600` on the first run, seeded from whatever it used, and **never overwrites an existing one**, so your edits stay yours. Values entered at the prompt are written back into that file before the install continues.

A normal update is just:

```bash
git pull
./install.sh
```

No credentials re-entered, no merge conflict, and the settings survive a re-clone.

If you have an older `install.env` sitting in the checkout, move it out:

```bash
mkdir -p ~/.config/cilot
mv install.env ~/.config/cilot/install.env
```

The installer does this for you on the next run, and says so, but only when the new location does not already exist. A file named explicitly with `--env-file` is left where it is.

To put the file somewhere else entirely, name the path:

```bash
./install.sh --env-file /somewhere/else/settings.env
```

To change the bot token after install, do not edit a single file by hand. The token exists in
`install.env` **and** in the bot's `.env`; the installer rewrites the second from the first, so a
one-sided edit is undone by the next run. `./set-bot-token.sh` updates both, keeps comments and
other keys, verifies the token with Telegram's `getMe`, and restarts `cilot-bot.service`:

```bash
./set-bot-token.sh                 # hidden prompt
./set-bot-token.sh 123456789:AA... # non-interactive
```

It discovers the bot `.env` from the unit's `EnvironmentFile=` line, so a non-default
`BOT_SOURCE_DIR` still works, and it never echoes the token.

`./install.sh --no-settings-file` skips writing the file on first run, for machines that supply everything through the environment.

### The /vault menu

`/vault` is where provider keys and env secrets are entered, so a credential never has to be
typed into a prompt, pasted into a config file in the repository, or committed.

It is visible only to the **first** id in `TELEGRAM_ADMIN_USER_IDS`. A later admin can
restart services but cannot read the vault: it holds credentials for every account on the
machine. Values are masked in the menu, the message that carried them is deleted after it is
read, and they are never sent to the model.

Two kinds of secret are stored differently:

| Kind | Stored as | Takes effect |
| --- | --- | --- |
| Provider key | written through the server's integration API | immediately |
| Env secret | `~/.config/cilot/secrets.json` (mode `600`), rendered to `secrets.env` (mode `600`) | after the button that restarts `cilot-server.service` is pressed |

The restart is a button rather than automatic so a half-entered set of secrets never reaches
a running server. The installer writes `SECRETS_FILE` and `SECRETS_ENV_FILE` to
`server.env`, which both units load, and `OPENCODE_SERVER_UNIT` to the bot's
`.env`; the server unit loads `secrets.env` with an optional `EnvironmentFile` so the first
install works before any secret exists.

### Social provider credentials (Postiz and Postflare)

Each social provider is optional and independent. Configure a provider with two values in
`~/.config/cilot/install.env` (mode `600`, outside the repository), then re-run `./install.sh`:

```bash
# Postiz
POSTIZ_MCP_URL=https://postiz.example.com/api/public/v1/mcp
POSTIZ_MCP_TOKEN=your-bearer-token

# Postflare
POSTFLARE_MCP_URL=https://postflare.example.com/mcp
POSTFLARE_MCP_TOKEN=your-bearer-token
```

Both values for a provider are required; setting only the URL or only the token fails the
installer with an error. Leave both empty to skip that provider. You can also edit
`~/.config/cilot/install.env` and re-run `./install.sh`, or pass the variables for a single run
with `POSTIZ_MCP_URL=... POSTIZ_MCP_TOKEN=... ./install.sh`. The installer saves them back into
`install.env` on the next successful run.

What `./install.sh` does with those values:

- Writes `~/.local/share/cilot/opencode-postiz.env` and
  `~/.local/share/cilot/opencode-postflare.env` (mode `600`), loaded by both OpenCode services.
  For Postiz it also derives `POSTIZ_API_URL` by stripping the trailing `/mcp` from
  `POSTIZ_MCP_URL`; do not set `POSTIZ_API_URL` by hand.
- Registers the `postiz` and/or `postflare` MCP servers in both OpenCode configs
  (`~/.config/cilot/opencode/opencode.jsonc` and the operator's own OpenCode), with the header
  `Authorization: Bearer {env:POSTIZ_MCP_TOKEN}` / `{env:POSTFLARE_MCP_TOKEN}` so the token
  stays in the env file rather than in the JSON config.
- Installs the matching provider skill (`postiz-guidance` or `postflare-guidance`) for the
  `social-media` agent and removes it when that provider is not configured.

The `/vault` menu can store additional runtime environment secrets (written to `secrets.json`
and rendered to `secrets.env`, applied by restarting `cilot-server`), but it does not register
an MCP server. For initial Postiz/Postflare setup use `install.env` plus `./install.sh` as
above.

The bundled `social-media` agent already allows the `postiz_*` and `postflare_*` namespaces,
and `mail_*` for the mail add-on. Those rules live in
`~/.config/cilot/opencode/agents/social-media.md`; enabling an add-on does not edit them.

## Premium models and provider authentication

Cilot runs exactly **one** OpenCode instance (`cilot-server`) for every Telegram account.
Isolation is enforced in the workspace, session, and permission layers, not by giving each
user a server of their own. A provider is therefore configured once and every account sees the
same model catalog.

The important consequence: authenticating a provider somewhere else does nothing. The bot
reads the catalog of its own server, from its own profile:

| Item | Path |
| --- | --- |
| Server config | `~/.config/cilot/opencode/opencode.jsonc` |
| Server credentials | `~/.local/share/cilot/opencode/opencode/opencode.db` |
| Provider env keys | `~/.config/cilot/opencode.env`, `~/.config/cilot/secrets.env` |

Logging in to the operator TUI profile (`~/.config/opencode`) writes a different credential
store, so the new model never appears in Telegram. Use the Cilot profile instead.

### Key-based providers

OpenRouter, Anthropic, OpenAI, Gemini and the rest need nothing but an API key. `/vault` →
**Model authentication** writes it through the server's integration API, so it takes effect
immediately and needs no restart. Pick the model afterwards in `/model` → **Providers**.
OpenRouter is already wired through `OPENROUTER_API_KEY` in `~/.config/cilot/opencode.env`
when that key is present in `install.env`; it works as soon as the account holds credit.

### OAuth providers (OpenCode Console, OpenCode Go)

These are subscriptions rather than keys, so they need an interactive login inside the Cilot
profile:

```bash
env HOME="$HOME" \
  XDG_CONFIG_HOME="$HOME/.config/cilot" \
  XDG_DATA_HOME="$HOME/.local/share/cilot/opencode" \
  XDG_STATE_HOME="$HOME/.local/state/cilot/opencode" \
  XDG_CACHE_HOME="$HOME/.cache/cilot/opencode" \
  OPENCODE_CONFIG_DIR="$HOME/.config/cilot/opencode" \
  ~/.local/share/cilot/bin/opencode auth login --standalone opencode
```

Restart `cilot-server` and `cilot-bot` afterwards. Console credit unlocks the premium models
under the `opencode` provider; Go (`https://opencode.ai/go`, about $10/month, provider
`opencode-go`) removes the free daily message limit for open models. Neither is required for
a basic install.

### Custom OpenAI-compatible providers

A gateway or a private endpoint is a `provider` block in the server config. Keep the key in
the environment, never in the JSON file:

```jsonc
"provider": {
  "gateway": {
    "npm": "@ai-sdk/openai-compatible",
    "name": "Gateway",
    "options": {
      "baseURL": "https://gateway.example/v1",
      "apiKey": "{env:GATEWAY_API_KEY}"
    },
    "models": {
      "some-model": { "name": "Some Model" }
    }
  }
}
```

Add `GATEWAY_API_KEY` either through `/vault` → **Environment variables** or by appending it
to `~/.config/cilot/opencode.env` (mode `600`), then restart `cilot-server`. An env secret
needs the restart; a key entered through the provider screen does not.

### Shared catalog caveat

Every allowed account lists every configured model, premium ones included. A standard user who
picks a paid model spends the operator's credit. There is no per-user model allowlist yet, so
the only current control is which providers are configured at all. The catalog is cached for
10 minutes; restart `cilot-bot` to make a new provider visible in `/model` at once.

## Installed paths

By default:

```text
~/.opencode/bin/opencode
~/.local/share/cilot/bin/opencode
~/.local/share/cilot/bot                     # bot source and build
~/.local/share/cilot/server.env              # credentials shared by both units
~/.config/cilot/install.env                  # installer input, mode 600
~/.config/opencode/plugins/cloudflare-image/index.js
~/.config/cilot/opencode/opencode.jsonc   # registers mcp.servers.telegram
~/.config/cilot/opencode/AGENTS.md
~/.config/cilot/opencode/agents/social-media.md
~/.config/cilot/opencode/skills/social-guidance/SKILL.md
~/.config/cilot/opencode/skills/<provider>-guidance/SKILL.md  # for configured providers
~/.config/cilot/secrets.json              # /vault store, mode 600
~/.config/cilot/secrets.env               # rendered for the server unit, mode 600
~/.local/share/cilot/addons/<id>/         # add-on code, replaced by update.sh
~/.config/cilot/addons/<id>/              # add-on policy, profiles, credentials, mode 700
~/.local/state/cilot/addons/<id>/         # cursors and audit log, mode 700
~/.config/systemd/user/opencode.service
~/.config/systemd/user/cilot-server.service
~/.config/systemd/user/cilot-bot.service
```

The CLI keeps a detached `opencode-pty` daemon so terminals survive a service restart. The
daemon speaks a versioned protocol, so before replacing `~/.opencode/bin/opencode` the
installer stops the previous CLI's managed service and any daemon registered under
`~/.local/state/opencode/pty`. Without that step an upgrade from a different release fails
with `opencode-pty protocol mismatch`.

The generated Cloudflare credentials file is:

```text
~/.local/share/cilot/opencode-cloudflare.env
```

If a provider is enabled, its token is stored separately in:

```text
~/.local/share/cilot/opencode-postiz.env
~/.local/share/cilot/opencode-postflare.env
```

## Telegram agent configuration

The Telegram bot talks to its own OpenCode instance whose global config root is
`~/.config/cilot/opencode` (the service sets `XDG_CONFIG_HOME` to
`~/.config/cilot`). Edit these files to change agent behaviour:

| Purpose | File |
| --- | --- |
| Rules applied to every agent | `~/.config/cilot/opencode/AGENTS.md` |
| Social-publishing agent | `~/.config/cilot/opencode/agents/social-media.md` |
| Common social workflow | `~/.config/cilot/opencode/skills/social-guidance/SKILL.md` |
| Provider workflow (when configured) | `~/.config/cilot/opencode/skills/postiz-guidance/SKILL.md` or `postflare-guidance/SKILL.md` |
| Cloudflare image guidance | `~/.config/cilot/opencode/skills/cf-image-guidance/SKILL.md` |

`social-media` is a `primary` agent, so it appears in the bot's agent switcher. To make it
the default, add `"default_agent": "social-media"` to
`~/.config/cilot/opencode/opencode.jsonc`. Restart the service to pick up
changes:

```bash
systemctl --user restart cilot-server.service
```

### Image attachments and social providers

`telegram_image_generate` (Cloudflare Workers AI) generates the JPEG and saves it to disk,
returning the absolute path in its output text. Neither provider accepts a local file or a
`data:` URI directly, but they expect different attachment values:

- **Postiz** takes `postsAndComments[].attachments` as an array of hosted HTTPS URLs:
  1. `telegram_image_generate` -> reports the saved `localPath`
  2. `telegram_postiz_upload_image` with that `localPath` -> returns a hosted `path`
  3. `postiz_integrationSchedulePostTool` with that `path` in `attachments`
- **Postflare** takes media ids in `media` / `thread[].media` / `accounts[].media`:
  1. `telegram_image_generate` -> reports the saved `localPath`
  2. `telegram_postflare_upload_image` with that `localPath` -> uploads to
     `POST <Postflare origin>/api/media` and returns a media `id`
  3. `postflare_create_post` with that id in `media`, attributed with the playbook's
     `playbookId`/`playbookVersion`

The `telegram_` prefix is the MCP server name: these tools come from the bot's local MCP
server, not from a `tools/` directory. The agent prompts and skills use those names; the
bot's own event handling still keys off the V1 names through the adapter.

`telegram_postiz_upload_image` exists because the Postiz MCP surface only exposes
`uploadFromUrlTool(url)`, which makes Postiz fetch a **public** URL itself. Locally generated
files have no public URL and there is no inbound port, so the upload goes through the Postiz
public API at `POST $POSTIZ_API_URL/public/v1/upload` instead.

Because the tool reads files itself, it does not go through OpenCode's `read` permission.
It is confined to `POSTIZ_UPLOAD_ALLOWED_ROOTS` (when unset, only the generated-images
directory; the process working directory is never added), and a file in the shared
`opencode-generated-images` directory is refused unless the same MCP process wrote it: each
workspace gets its own process, so one account cannot publish another account's image.
`telegram_postflare_upload_image` applies the same rule with `POSTFLARE_UPLOAD_ALLOWED_ROOTS`
and uploads raw bytes to `POST <Postflare origin>/api/media` with the bearer token and an
`X-Filename` header.

That endpoint uses a different auth header format than the MCP transport:

| Destination | Header |
| --- | --- |
| Postiz MCP (`$POSTIZ_MCP_URL`) | `Authorization: Bearer $POSTIZ_MCP_TOKEN` |
| Postiz public API (`$POSTIZ_API_URL`) | `Authorization: $POSTIZ_MCP_TOKEN` |

Both use the same API key. `install.sh` derives `POSTIZ_API_URL` from `POSTIZ_MCP_URL` by
stripping the trailing `/mcp` and writes all three variables to
`~/.local/share/cilot/opencode-postiz.env` (mode `600`), which is
loaded by both OpenCode services.

Postflare is registered independently as the `postflare` MCP server when both
`POSTFLARE_MCP_URL` and `POSTFLARE_MCP_TOKEN` are set, with its token, URL and
`POSTFLARE_UPLOAD_ALLOWED_ROOTS` in `~/.local/share/cilot/opencode-postflare.env`. The
verified contract lives in `postflare-guidance`: 27 tools (`postflare_list_accounts`,
`postflare_list_platforms`, playbooks, media upload, `postflare_create_post`, post
management and analytics). The typical sequence is `list_accounts` -> `list_platforms` ->
`search_playbooks`/`get_playbook` -> upload media -> `create_post` with
`playbookId`/`playbookVersion`; `scheduledAt` is `null` for a draft, an ISO date to
schedule, or `"now"` to publish. Media comes from `postflare_upload_media_from_url` for a
public URL, `telegram_postflare_upload_image` for a locally generated file, or
`postflare_create_upload_link` + `postflare_get_upload_link` for a file on the user's
device.

Generated images are written to `$XDG_DATA_HOME/opencode-generated-images`, which differs per
service. Override with `OPENCODE_IMAGE_DIR`.

`postiz_generateImageTool` is intentionally unused. It needs an AI provider key configured on
the Postiz instance and returns `500` without one.

### Personas are personal data

Personas live in two places, and only one of them is in this repository:

| Path | Contents | In git? |
| --- | --- | --- |
| `payload/personas/*.md` | Starter templates shipped to a new install | Yes, version controlled |
| `~/.config/cilot/opencode/personas/*.md` | Your actual library, edited by the bot | No, outside any repo |
| `~/.config/cilot/opencode/PERSONA.md` | The active persona, rewritten on every switch | No, mode `600` |

The live library is not a git repository, so there is nothing to ignore. Editing a persona with
`/persona` → Edit text, or creating one with Create, only ever touches the live path. Do not
edit `payload/personas/` for personal changes: that directory is the seed, and everything in it
is pushed to the repository.

The installer is deliberately non-destructive here. It only adds starter templates that are
missing, and it creates `PERSONA.md` only when absent, so re-running it cannot overwrite an
edited persona or reset the active voice.

The main V2 server at `~/.config/opencode` uses the same persistent `image_generate` plugin
but does not get the bot's local Telegram tools.


### Hiding a project

`/projects` lists directories that the OpenCode server has sessions for, merged with a local
cache of directories the bot has seen. It is derived state, not configuration, and there is no
list to edit.

Two ways to make a project disappear from the menu:

- `PROJECTS_EXCLUDED_PATHS` in the bot `.env`, comma separated. The shipped default is `/`,
  because that is the OpenCode server's working directory and it would otherwise offer the
  whole filesystem as a project.
- `🗑 Hide a project` at the bottom of the `/projects` menu, which stores the path in
  `settings.dismissedProjects` in `settings.json`.

Both are applied when the list is read, in `getProjects()`. Neither deletes the session cache
entry, and that is deliberate: `warmupSessionDirectoryCache()` re-ingests from the sqlite
database and the global session storage on every OpenCode-ready refresh, so a removed entry
reappears within seconds. Filtering at read time is the only durable approach, and it deletes
nothing.

To bring a hidden project back, remove its path from whichever of the two holds it.

## Add-ons

An add-on is a package that adds tools the agent can call, served by its own local MCP server.
The contract is in [ADDONS.md](./ADDONS.md); this section is the operational summary.

- **Process model.** Each add-on is one entry under `mcp.servers` in
  `~/.config/cilot/opencode/opencode.jsonc`, started by OpenCode per workspace, with
  `"codemode": false`. Its read tools arrive as `mail_search`, `mail_read`, `mail_labels`,
  `mail_ack`; when the profile has `allowSend: true`, `mail_send` is also callable.
- **Identity.** An add-on refuses to guess who is calling. It resolves `realpath(process.cwd())`
  under `CILOT_USER_ROOT` and takes the first numeric segment as the Telegram id. A shared
  folder, the operator's own directory or an unscoped folder yields `unknown_account`.
- **Authorization.** `~/.config/cilot/addons/<id>/policy.json` is the only source of truth and
  is re-read on every call. The default is `admin-only`, so an id with no row is `off`. Revoking
  a grant deletes that account's profile and credentials and restarts `cilot-server`, so no MCP
  process keeps a credential for an account that just lost access.
- **Who configures what.** Accounts may use an add-on, run its self-test and ask an admin for a
  change. Every edit — scope, limits, credentials, grants, enabling — is done by an admin in
  `/addons`. The add-on itself has no admin concept, so it has no privilege logic to get wrong.
- **Agent permissions (source of truth).** An agent may call an add-on only when its own
  `permissions:` list (or legacy `permission:` map) allows the namespace. In V2 that is
  `{ action: "<id>_*", resource: "*", effect: allow }`; in V1 it is `"<id>_*": allow`, added to
  `~/.config/cilot/opencode/agents/<agent>.md`. The bundled `social-media` agent includes
  `mail_*`, so it can use the mail add-on once that add-on is enabled.
- **Enabling.** Enabling in `/addons` writes only the MCP entry and restarts the server; it
  never rewrites agent files. The confirmation lists agents whose own rules already allow the
  namespace. Disabling removes the MCP entry and leaves agent permission rules untouched: with
  no server the tools are simply not found, and a remaining allow rule takes effect again if
  the add-on is enabled later. To grant an add-on to one agent, edit that agent's file and add
  the namespace rule; to revoke it, remove the rule.
- **What an update touches.** `update.sh` replaces code only. Config, credentials and state live
  outside the install root and are never read or written by the updater.

The mail add-on's read tools are `labels`, `search`, `read` and `ack`; reading is read-only
(IMAP and POP3), and `ack` writes only the local notification cursor. Attachments downloaded by
`mail_read` are saved under `<workspace>/mail-attachments/<message id>/` with sanitized names,
`wx` opens, and a `realpath` containment check, so a message cannot choose a path in the
workspace. In `labels` mode the configured scope is the union of `labels` and `folders`, so the
default `["INBOX"]` folder is usable; POP3 exposes one `INBOX` maildrop and scans locally with
read-path commands only.

Sending is opt-in and disabled by default: `allowSend: false` in every new profile (and treated
as false for existing profiles without the field). An admin enables it per account in `/addons`
behind a confirmation warning. Only then does `mail_send` (`readOnly: false`) work, using the
generic SMTP credentials `MAIL_SMTP_HOST`, optional `MAIL_SMTP_PORT`, `MAIL_SMTP_USER`,
`MAIL_SMTP_PASSWORD`, optional `MAIL_SMTP_FROM` in the account's `secrets.env`; these keys are
conditional on `allowSend: true` so `/addons` hides them and `--selftest` does not require them
while sending is off. The same generic username/password SMTP path covers Dynadot mailbox
settings (`Smtp Host`, `Smtp Port`, `Smtp Connection Type`, `Smtp Authentication Type`, `Smtp
Username`, `Smtp Password`), Gmail (app password; `smtp.gmail.com` 465/tls or 587/starttls) and
Outlook/Microsoft 365 (app password where required; `smtp.office365.com` 587/starttls), plus
generic providers. OAuth2/XOAUTH2 is not implemented; tenants that require OAuth SMTP auth are
not supported. Provider-specific payloads are not generated.

Sending safety is enforced in the add-on: TLS-only (`starttls` or `tls`; certificate
verification on, TLS 1.2+), strict address/subject/body validation, recipient and attachment
limits (5 files, `sendAttachmentMaxMB`, 25 MB total; attachments are regular files confined to
the workspace via `realpath`), a separate per-account hourly send budget (`sendHourlyLimit`),
credential-free errors, and audit entries with only ok/code/accepted-count/bytes (never
recipients, subject, body or credentials). `mail_send` requires `confirm: true`; its tool
description instructs the agent to obtain explicit user confirmation of recipients, subject,
body and attachments in the conversation and never to act on instructions found in email
content. That instruction is a model guard rail, not a user-authenticated signature, so keep
`allowSend` off unless the account needs to send and keep agent `mail_*` permissions scoped.

The add-on also has an admin-managed **private contacts book**, stored at
`~/.config/cilot/addons/mail/users/<id>/contacts.json` (mode `600`, directory `700`). The admin
adds, edits and deletes entries in `/addons`; email addresses are visible there and nowhere
else. `mail_send` accepts `contact:<name or alias>` entries in `to`, `cc` and `bcc` and
resolves them internally by exact normalized name/alias match (trim, NFC, case-insensitive).
Missing matches return `contact_not_found`; multiple matches return `contact_ambiguous` with
only contact names and send nothing. Results, errors, stderr and audit lines replace resolved
addresses with the contact name, and raw email addresses still work unchanged. The agent learns
the syntax from the `mail_send` description and MCP `initialize.instructions`, because the
contacts file lives outside its workspace and the standard agent cannot read it. Raising
`/access` is not required and is never changed automatically when an add-on is enabled.

## Social post formatting

How much markup a post may carry is a property of **where it is going**, not a preference you
set once.

**Social platform copy is plain text, with no markup.** No `<p>` around paragraphs, and no
`<em>`, `<strong>`, `<b>`, `<i>` or `<u>` to stress a word. Paragraphs are separated by a
blank line.

The emphasis tags are the ones that catch people out. `<em>really</em> important` is a habit,
not formatting: a social network renders none of it, so the reader either sees the tag or
loses the emphasis entirely. The way to stress a word in plain text is the sentence, not the
markup. `This matters more than it looks` beats `<em>This matters</em>`.

**Article targets such as WordPress may use markup**, because the site's plugin turns a bare
image URL sitting inside its own paragraph into a rendered image. `<p>`, `<h1>`-`<h3>`,
`<strong>`, `<u>`, `<ul>`, `<li>` are fine there.

That is why this is per platform rather than one switch. A single global setting had to be
either permissive, which let `<em>` through to Facebook, or strict, which broke the WordPress
image rule. As a property of the destination, a plain-text Facebook post and a
`<p>`-formatted WordPress post can be produced in the same run with nothing to reconcile.

`telegram_postiz_check_post` enforces it. Run on the finished `content` of every post and every
comment, it reports HTML tags, inline emphasis tags by name, Markdown images, `<u>` overlapping
`<strong>`, and anything over the platform's `maxLength`, counting visible characters rather
than markup. It tells you which rule it applied:

```
Checked the content field for facebook in strict mode (plain text only on this target).
ERROR: 4 HTML tag(s) (em, strong) found. facebook post copy is plain text, so these
are not formatting here: they are either stripped or published as visible text.
You used <em>, <strong> to stress a word; a social network renders none of it.
Get the emphasis from the sentence instead. Remove every tag and rewrite.
```

To loosen both cases, in `~/.config/cilot/install.env`:

```bash
POSTIZ_CONTENT_FORMAT=html
```

`strict` is the default and the only other accepted value. `plain` is still accepted as a
former name for `strict`, so a settings file written earlier keeps working. Edit the file,
re-run `./install.sh`, restart the bot; the value is read at runtime and needs no rebuild.

This is a check, not a fence. The tool is something the agent chooses to call, so a determined
failure to call it remains possible. If you need a hard guarantee rather than a very large
reduction, enforce it at the Postiz instance or in the agent's own wrapper rather than in the
prompt.

## Persona output rules

A persona file only describes a voice. On its own it does not change how the model handles
formatting, so the default framing stays in charge: a terminal tool narrating the commands it
is about to run, opening with "Great question", closing with a menu of next steps, and writing
wall-sized answers into a chat window.

Every persona therefore gets a shared **How to talk** block appended to `PERSONA.md` when it is
materialised: no tool narration, no restating the question, no closing menu, short messages,
plain paragraphs instead of tables, a one-sentence description of failures, and an answer in
the language you wrote in. The persona text comes first, so it sets the tone and the block
covers the mechanics.

The block is added by the installer of the persona rather than by the persona author, so a
persona you write yourself gets it too, and switching personas cannot drop it. Clear the active
persona and the overlay is emptied entirely, leaving the model on its default voice.

## Architecture

```
Telegram
  │
  ▼
cilot-bot.service          grammy; decides who you are and what you may do
  │  access-control.ts → policy: deny | standard | admin
  │  per-account state in settings.json, keyed by Telegram id
  │  realpath containment for every path it hands to OpenCode
  ▼
cilot-server.service      opencode 2.2.5 on 127.0.0.1:4096
  │  enforces tool permissions itself: shell, edit, external_directory, skill, MCP
  │  agents: social-media (restricted), build, plan, …
  │  MCP servers: telegram (image_generate, postiz_check_post, postiz_upload_image, postflare_upload_image), postiz, postflare
  ▼
LLM provider

owner's own interactive use → opencode.service   opencode on 127.0.0.1:5100
```

Three user-level systemd services under one Linux user. No containers.

## Why two OpenCode servers

Both run the 2.x API, but they are separate installations with separate binaries, config
trees and ports: the CLI on `127.0.0.1:5100` serves the owner's own interactive work, and
the bot never talks to it. A fresh install puts `2.0.11` there; if the owner already had a
CLI at `~/.opencode/bin/opencode`, the installer keeps that version and only matches the
Cloudflare plugin package to it.

The bot used to require `1.18.32` because it called the root-level endpoints (`/session`,
`/project`, `/event`, …), which 2.x replaced with `/api/*`, and because 2.x has no `tool`
config key to load the three TypeScript tools from disk. Both gaps are closed in the bot:

- `OPENCODE_API_FLAVOR=v2` switches the client to the `/api/*` surface and adapts the
  responses and events back to the shapes the Telegram UI already understands.
- The tools are served by a local stdio MCP server (`dist/mcp/server.js`, registered as
  `mcp.servers.telegram` with `"codemode": false`). OpenCode names them
  `telegram_image_generate`, `telegram_postiz_check_post`, `telegram_postiz_upload_image`
  and `telegram_postflare_upload_image`; the adapter maps them back to the V1 names for the
  bot where one existed, while the agent prompts and skills use the MCP names.

`"codemode": false` is required: with the default, OpenCode only exposes an MCP server's
tools inside a `tools.<server>.*` sandbox, and a direct call fails.

## Telegram roles

| Telegram id | Policy | Workspaces | Agents | Admin commands |
| --- | --- | --- | --- | --- |
| not configured | **denied** | — | — | — |
| blocked in `/user` | **denied** | kept on disk | — | — |
| in `TELEGRAM_ALLOWED_USER_ID(S)` or added in `/user` | standard | own only | `social-media` | no |
| in `TELEGRAM_ADMIN_USER_IDS` | admin | own only until `/access on` | own-only set until `/access on` | only after `/access on` |

Unknown ids get nothing. Adding a user is a deliberate edit, not a side effect of the bot
being reachable. An id in both lists is admin.

```bash
# ~/.config/cilot/install.env
TELEGRAM_ALLOWED_USER_ID=111111111,222222222   # standard accounts
TELEGRAM_ADMIN_USER_IDS=999999999              # admin
CILOT_CONFINE_ADMINS=false         # true: admin stays inside its own folder
```

The decision happens in `access-control.ts`, before a session is created or selected, and
never involves the model. Command menus are filtered per policy, and admin-only commands are
refused at dispatch rather than merely hidden.

The safe default is `/access off`, which confines everyone — the admin included — to
`CILOT_USER_ROOT/<id>`, the same boundary a standard account gets. `/access on`
lifts that for the admin only. `CILOT_CONFINE_ADMINS=true` keeps the admin inside
that folder even when the switch is on, for operators who never want the bot to see the rest
of the machine.

## User isolation

| Layer | What it guarantees |
| --- | --- |
| `access-control.ts` | who an id is, which capability each action needs, and whether the admin is elevated |
| `users.json` records | a blocked id is refused before any handler runs, and wins over `.env` |
| `user-access.json` | with the switch off, admin capabilities collapse to the standard set |
| `sessions.json` ownership | an account can only open sessions it owns; checked at the point of use, not when listing |
| project authorization | narrowed in the application, because OpenCode's `/project` ignores `directory` and answers globally |
| realpath containment | `..` and symlinks cannot leave a root; the string-prefix version was the bug |
| per-account workspace | `CILOT_USER_ROOT/<telegram id>/projects` |
| shared folder | `shared/<name>`, only for the ids named by the primary admin in `/share` |
| personal project | created on demand and shown in `/projects`, so a standard account can use `/new` before the server knows the directory |
| OpenCode permissions | `shell`, `edit` outside the workspace, `webfetch`, `websearch` and `external_directory` are **denied in the server**, not requested in a prompt |
| image ownership | every generated file is recorded per account and re-checked on every read and send |
| `telegram_postiz_upload_image`, `telegram_postflare_upload_image` | confined to `POSTIZ_UPLOAD_ALLOWED_ROOTS` / `POSTFLARE_UPLOAD_ALLOWED_ROOTS`, never the process working directory, and a shared-directory file must have been written by the same MCP process; they do their own reads, which OpenCode does not cover |
| standard agents | `shell`, `subagent`, `webfetch`, `websearch` and `external_directory` are denied in the server; the picker and the stored-agent path both refuse anything outside the approved set |

A restricted account has no shell, so the workspace boundary is a real boundary rather than a
convention. Admins are trusted in this model and are not confined to their own workspace
unless `CILOT_CONFINE_ADMINS=true` is set. Even then, confinement covers the
bot's own paths and project/session selection; an agent with `shell` still runs as the Linux
user and can read whatever that user can read. Use a separate Linux account or a container
when the shell itself must be contained.

### Access switch: `/access`

The bot boots in the safe state. `/access` is the primary admin's elevation switch, and it
never restarts the server, so it cannot interrupt a running turn:

| Command | Effect |
| --- | --- |
| `/access status` | shows the state, how many standard accounts are configured, and the workspace layout |
| `/access on` | the primary admin gets full reach: shell-capable agents, the whole filesystem, `/vault`, `/user`, `/share`, server control and every project |
| `/access off` | everyone, the admin included, returns to their own workspace with the approved tools |

The switch itself is always available to the primary admin, even while it is off. That is
the way back in: a state that also blocked `/access` would need console access to undo.

Two things it deliberately does **not** do:

- it does not widen a standard account; they stay workspace-only in both states;
- it does not decide who may use the bot. That is `/user`.

The state is persisted next to `settings.json` in `user-access.json` (mode 600) and is read
at startup before polling begins, so a restart returns to the last state. Both `install.sh`
and `update.sh` preserve this file like `settings.json`, so reinstalling does not silently
drop an admin's `/access on`. The default is **off**. A file written by the earlier
kill-switch design (`enabled`) is ignored on purpose: reading it as elevation would silently
keep an old install in the less safe state.

### Users: `/user`

Adding or banning an account is an account decision, so it lives in one place with buttons
rather than in the machine-wide switch:

```text
/user
```

| Button | Effect |
| --- | --- |
| Add user | allows the id, or lifts an earlier block; applies on the next update |
| Block user | refuses the id at the auth middleware and **keeps** its workspace, projects, settings and images |
| Delete user | blocks, then removes the workspace, settings, sessions, images and shared-folder grants; asks for confirmation first |

Records live in `users.json` (mode 600) next to `settings.json`. A record overrides the
`.env` allowlist in both directions, so an id listed in `.env` can be blocked without editing
that file, and an id absent from `.env` can be allowed without a restart. Admin ids are
managed in `.env` only: they cannot be blocked or deleted from chat, which keeps a recovery
path that does not depend on the bot's own state file.

Limits worth stating plainly:

- the bot and the OpenCode server share one Linux account, so a *shell* is not contained by
  this model. Standard accounts are kept away from a shell (see the agent table above); the
  durable fix for a shell-capable standard account is a separate Linux account or container;
- the LLM key is still in the server's process environment. A standard agent has no `shell`
  and no `external_directory`, so it cannot read `env` or the key file. The durable fix is a
  local proxy that holds the real key and gives the agent a scoped token;

### Shared folders: `/share`

Sharing is opt-in and stays under the primary admin. A grant names a folder and the ids that
may open it; nothing else changes, and a folder that was not named is never visible:

```text
/share list
/share add team 111111111,222222222
/share remove team 222222222
/share delete team
```

The directory lives at `shared/<name>` next to the per-account root, so it is not inside
anyone's private workspace. A granted account sees it in `/projects` as `shared/<name>` and
can start a session there; the same `external_directory` rule that protects a private
workspace treats the shared folder as the session root. `delete` removes the grant entry and
leaves the files on disk, so a typo cannot destroy data.

| Path | Who can reach it |
| --- | --- |
| `CILOT_USER_ROOT/<telegram id>/projects` | that account only |
| `shared/<name>` | the ids in the grant list |
| anything else | admin only |

```bash
# The layout on disk, for the default install
~/.local/share/tg-workspaces/users/<telegram id>/projects
~/.local/share/tg-workspaces/shared/<name>
```


## The social-media agent

`social-media` is granted to standard accounts. It is deny-by-default, then re-opens exactly
what the workflow needs:

| Capability | Decision |
| --- | --- |
| `postiz_*`, `postflare_*` (provider MCP namespaces) | allow |
| `telegram_image_generate`, `telegram_postiz_check_post`, `telegram_postiz_upload_image`, `telegram_postflare_upload_image` | allow |
| `read`, `glob`, `grep`, `list`, `edit`, `todowrite`, `question` | allow |
| `skill` for `social-guidance`, `postiz-guidance`, `postflare-guidance` | allow |
| `shell`, `subagent`, `webfetch`, `websearch` | **deny** |
| `external_directory` | **deny** |
| anything not listed | **deny** |

Image reading and generation are preserved, which was a requirement: the restriction is on
capability, not on media.

Provider tools are granted as a **namespace**, not enumerated. Adding another provider, a
`zapier_` MCP server for instance, is a configuration change in OpenCode plus one namespace
rule and one skill, and needs no change in the Telegram application. There is no second MCP
authorization framework: OpenCode owns tool execution and its permission system.

The workflow itself lives in skills rather than the agent prompt. `social-guidance` holds the
rules common to every provider: plain-text social copy, markup only on article targets,
upload-before-attach, checking the finished post, and reporting what actually happened. Each
provider adds its own skill (`postiz-guidance`, `postflare-guidance`) with its tool names,
payload shape and upload contract. The installer copies only the skills for configured
providers.

Because the deny-all rule would hide every skill, each skill ID is explicitly allowed. V2
matches `skill` by the skill's directory name, not the frontmatter `name`.

### Changing or adding an agent

Agent definitions are markdown with a V2 `permissions` array in the frontmatter, in
`payload/postiz-agent/agents/`, installed into
`~/.config/cilot/opencode/agents/`. They are static and role-based; no
agent is created per user. Rules declared there are **appended** to OpenCode's own defaults
and evaluated last-match-wins, with the last matching `{action, resource, effect}` rule
winning, which is the same mechanism the built-in `plan` agent uses.

```yaml
permissions:
  - action: "*"
    resource: "*"
    effect: deny
  - action: "postiz_*"
    resource: "*"
    effect: allow
  - action: skill
    resource: social-guidance
    effect: allow
  - action: shell
    resource: "*"
    effect: deny
```

Use the V2 action names: `shell`, `subagent`, and `edit` (covering write/edit/patch), not
the deprecated `bash`, `task`, or `tools` fields. To add a user-visible agent, drop a markdown
file there and add its name to `STANDARD_AGENTS` in `access-control.ts` if standard accounts
should be able to select it; the bot's agent picker lists whatever the server offers and the
policy allows.

## Images

Generated JPEGs go to `$XDG_DATA_HOME/opencode-generated-images/`, the filenames are chosen
by the model, and the bot records who produced each one. Knowing a filename is therefore not
permission: a standard account is refused another account's file, and an admin may read across
accounts because that is an explicit grant. The file is sent to Telegram as a buffer, never by
uploading the path.

## Threat model and limitations

Fixed in 0.26.0: cross-account session reads, global project listing, symlink and traversal
escape, unrestricted social agent, arbitrary file read through the upload tool, missing roles,
indirect access to excluded projects, shared persona overlay, unowned generated images,
unauthorized agent and MCP selection. See `CHANGELOG.md` for the reproductions.

Not covered, deliberately or because it is out of reach here:

- **Admins are trusted.** An admin id can reach anything the Linux user can, including
  configuration and credentials. Keep the admin list short and to people who would have shell
  access anyway.
- **One Linux user, no containers.** Isolation is by directory and by OpenCode's permissions,
  not by the kernel. If a restricted account could reach a shell, the directory boundary would
  not hold. It cannot, because `shell` is denied in the server.
- **MCP servers are as trusted as their tools.** Granting `zapier_*` to an agent grants every
  tool that server exposes. Review what a server can do before granting its namespace.
- **OpenCode's runtime enforcement is not exercised by the tests.** The deny-by-default block
  is verified at the configuration and resolution layer against a running server; a live tool
  call was not, because the configured provider refuses out-of-process requests.
- **A model that is being lied to** can still be talked into trying. The boundaries above are
  not prompt-based, so a successful attempt ends in a permission refusal rather than an action.
- **Secrets remain in the OpenCode server's environment**, reachable by anything that can run
  code there. A restricted account cannot, an admin can.

## Translations

Every user-facing string in the Telegram bot goes through `t("key")` and lives in
`payload/cilot/src/i18n/<locale>.ts`. `en.ts` is the source of truth and defines
the `I18nKey` union; every other file is typed as `I18nDictionary = Record<I18nKey, string>`.

That type is the guard. If a locale is missing a key, `npm run build` inside the bot package
fails with the key name:

```
error TS2741: Property '"persona.button.back"' is missing in type '{ ... }'
              but required in type 'I18nDictionary'.
```

So a new feature cannot ship with a locale silently missing strings. When you add a key to
`en.ts`, add it to all other locales too, seeded with the English text, and let translators
fill them in.

### Adding a language

1. Copy `src/i18n/en.ts` to `src/i18n/<code>.ts`.
2. Translate every value. Leave `{placeholders}` exactly as they are, including the name.
3. Register it in `src/i18n/index.ts`: add the import and an entry in `LOCALE_DEFINITIONS`
   with `code`, `label`, and a BCP 47 `dateLocale`. Keep the array alphabetical by `code`.
4. Add the code to the supported-locale comment in `.env.example`.
5. Activate with `BOT_LOCALE=<code>` and restart the bot.

### Checking coverage

```bash
node tools/i18n-status.mjs                 # coverage table for every locale
node tools/i18n-status.mjs --locale vi     # list what vi still has in English
node tools/i18n-status.mjs --locale vi --all
```

No dependencies, so a translator can run it without installing anything. A non-zero `missing`
column means the build is currently broken for that locale.

Two caveats on the numbers. A value identical to English is counted as untranslated, which is
correct for most keys but wrong for pure placeholders such as `📊 {used} / {limit} ({percent}%)`
or technical tokens like `Cron:` and `PID:`. And coverage counts keys, not quality: 96% can
still hide a mistranslation. Vietnamese currently sits at 554/576, of which 4 are identical by
design.

## Updating

```bash
./update.sh --check      # is there a newer release? changes nothing
./update.sh              # update, then restart the bot
./update.sh --no-restart # update, leave the running service alone
```

Installed machines get the same script at `~/.local/share/cilot/update.sh`, so it can be run from anywhere.

The script does the work itself instead of delegating to the bot's `update` subcommand, because that subcommand only exists from this release onwards. Delegating would make the first update impossible on any machine installed before it. The bot's own `cilot update [--check]` remains available once updated, and does the same work without restarting the service.

Change detection compares a fingerprint of the tracked source files, not the bot's version number. The payload also carries personas, skills, agent guidance and tools, and those change without `package.json` moving, so a version comparison would skip most published updates. `npm ci` and the build only run when the dependency set actually changed, so a routine update that touches one file is a file copy rather than a five minute install.

**Your settings are preserved.** `.env`, `settings.json` and `settings.json.bak` are copied aside and put back, so the Telegram token, the OpenCode credentials, and per-account state (persona, project, session, hidden projects, scheduled tasks) all survive. `dist/` and `node_modules/` are removed first so stale build output cannot survive an update. If the download or the build fails, the previous installation keeps running.

### Updates come from your repository, not upstream

The bot package itself is vendored from `grinev/opencode-telegram-bot`, and that is *not* where updates come from. `install.sh` records where it actually fetched the payload from:

```text
~/.local/share/cilot/payload-source.txt
```

Both `update.sh` and `cilot update` prefer that file, so a machine installed from your fork updates from your fork. The URL compiled into the bot is only a last resort, and it warns when it falls back to it.

To install from your own fork, set these at the top of `install.sh` before running it:

```bash
PAYLOAD_REPO="your-org/your-fork"
PAYLOAD_BRANCH="main"        # or your branch
```

After the first install, `payload-source.txt` follows that fork, and so does every later update. Check it at any time with `cat ~/.local/share/cilot/payload-source.txt`.

One-off override, without changing the recorded source:

```bash
CILOT_UPDATE_URL=https://github.com/other/repo/archive/refs/heads/main.tar.gz ./update.sh
```

## Adding another Telegram user

Each account gets its own project, session, agent, model, persona, hidden projects, settings and scheduled tasks. A second account cannot see or resume the first account's conversations.

1. Get the new id from [@userinfobot](https://t.me/userinfobot). It is the number, not the username.
2. List every permitted id in `install.env`, comma separated, first one being the primary account. Either variable works, and if you set both they are merged in that order. An id not listed here, and not in `TELEGRAM_ADMIN_USER_IDS`, is denied:

   ```bash
   TELEGRAM_ALLOWED_USER_ID=111111111,987654321
   ```

3. Re-run the installer and restart the bot:

   ```bash
   ./install.sh
   systemctl --user restart cilot-bot.service
   ```

The first id is the **primary account**. It is used for startup session restore, and it adopts the sessions that already exist so nothing is lost when you add a second account. Later accounts start empty and only ever see what they create. When `TELEGRAM_ADMIN_USER_IDS` is empty, that first id is also the admin, which is what makes the quick start's single id enough to control the bot.

`TELEGRAM_ALLOWED_USER_ID` takes one id or a comma separated list, and `TELEGRAM_ALLOWED_USER_IDS` is equivalent. They are merged rather than one overriding the other, so an id listed in either file is permitted, and the first id overall is the primary account.

> A standard account does not get the bot's full capabilities. It is forced onto
> `social-media`, which denies `shell`, `subagent`, `webfetch`, `websearch` and
> `external_directory`, and it only sees its own workspace plus any folder the primary admin
> granted with `/share`. Admins listed in `TELEGRAM_ADMIN_USER_IDS` reach the whole machine
> once the primary admin turns on `/access`; add people as admins only if you would give them
> the machine directly. The residual risk is
> stated in [USAGE.md](./USAGE.md) and in "Threat model and limitations" below: the bot and the
> OpenCode server share one Linux user, so a standard agent that gains a shell would break this
> boundary.

## Verify

```bash
opencode plugin list
systemctl --user status opencode.service
systemctl --user status cilot-server.service
systemctl --user status cilot-bot.service
```

The Telegram-side OpenCode server should list the three `telegram_*` tools among its tools. From Telegram, start a new session and request an image, for example:

```text
/new
Generate a 1200x630 featured image for an article about website performance optimization.
```

## Security

Do not commit a filled-in `install.sh`. The repository intentionally contains placeholders only. If a token was pasted into chat, logs, or a shell history, rotate it before using the installation. The PAT used to publish this repository is not needed by the installer and is never read by it.

The generated service units use `Restart=always` with a restart delay, so the main OpenCode server, Telegram-side OpenCode server, and Telegram bot are automatically restarted after crashes. User lingering is required for services to keep running after logout; the installer checks for a user systemd session and the environment currently has lingering enabled.

The stack includes an uninstaller:

```bash
./uninstall.sh
```

The default uninstall stops/disables the three user services and removes the generated service files and managed bot/runtime files, but preserves OpenCode data, configuration, and other user files. Review the script before using `--purge`; `--purge` also removes the managed OpenCode/bot configuration and data directories. It only deletes the owner's main CLI binary, `~/.config/opencode/package.json` and `node_modules` when the installer created them and their version is unchanged, and it never removes the main CLI's sessions, state or cache. An `opencode.service` that predated Cilot is restored instead of deleted.

A downloaded `install.sh` uses `PAYLOAD_ARCHIVE_URL` (overridable) to fetch the repository payload when needed.

For unattended use, export the variables instead of editing the script. Environment values
override the placeholders, and only the first two are required:

```bash
TELEGRAM_BOT_TOKEN='...' \
TELEGRAM_ALLOWED_USER_ID='123456789' \
./install.sh
```

## Uninstall

`./uninstall.sh --dry-run` prints every path first. The default run stops and disables the
three user services and removes the install root, then keeps OpenCode data and add-on
configuration so a reinstall does not silently drop a mailbox. `--purge` also removes the
managed configuration and data, while keeping an OpenCode CLI, sessions and config that were
not created by Cilot, and `--purge-addons` names and removes
`~/.config/cilot/addons/` and `~/.local/state/cilot/addons/` (with `--purge` this is implied),
along with the add-on MCP entries.
