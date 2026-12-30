#!/usr/bin/env bash
set -Eeuo pipefail

log() { printf '[installer] %s\n' "$*"; }
die() { printf '[installer] ERROR: %s\n' "$*" >&2; exit 1; }

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
PAYLOAD_DIR="$SCRIPT_DIR/payload"

usage() {
  cat <<'USAGE'
Usage: ./install.sh [options]

Installs OpenCode, the Cilot agent, the Cloudflare image tool, and the user
services. Settings and credentials are read from install.env, not from this
file, so `git pull` never conflicts with them. See README.md.

Options:
  --env-file PATH    read settings from PATH instead of the default locations
  --no-settings-file do not create install.env on first run
  --check, --preflight  report the machine's readiness and change nothing
  --enable-addon ID   register a bundled add-on during install instead of in /addons
  -h, --help          show this message

Settings are taken from the first of these that provides them:
  1. the environment
  2. --env-file PATH, or $INSTALL_ENV_FILE
  3. ~/.config/cilot/install.env
  4. ./install.env, if you keep it in the checkout
  5. the placeholders at the top of this file, which then fail and say what is missing

The file lives outside the repository on purpose. A fresh install writes it to
~/.config/cilot/install.env, because re-cloning the repo
into a new directory is how you normally pick up a fix, and that would take
anything stored inside the checkout with it.
USAGE
}

# The settings file location has to be settled before the settings are read, so the
# arguments that choose it are scanned here rather than in main().
while [[ $# -gt 0 ]]; do
  case "$1" in
    --env-file)
      [[ $# -ge 2 ]] || die "--env-file needs a path."
      INSTALL_ENV_FILE="$2"; export INSTALL_ENV_FILE; shift 2 ;;
    --no-settings-file) INSTALL_ENV_WRITE=0; export INSTALL_ENV_WRITE; shift ;;
    --enable-addon)
      [[ $# -ge 2 ]] || die "--enable-addon needs an add-on id."
      ENABLE_ADDONS+=("$2"); shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) break ;;
  esac
done

# ------------------------------------------------------------------ settings
# Settings and credentials are read from a file OUTSIDE the repository, because the
# repository is disposable: re-cloning it into a new directory is the normal way to pick up
# a fix, and anything stored inside it is destroyed by that. Credentials belong in the
# user's own config directory, which is where a fresh install puts them.
#
# In order of precedence, first match wins:
#   1. the environment                       TELEGRAM_BOT_TOKEN=... ./install.sh
#   2. INSTALL_ENV_FILE, or --env-file PATH  an explicit path
#   3. ~/.config/cilot/install.env    the default location
#   4. ./install.env                         legacy, next to this script, warned about
#   5. the placeholders below, which fail validation and name what is missing
#
# The file is plain KEY=value lines and is sourced, so it can hold quotes and spaces. The
# installer creates it with mode 600 and never overwrites an existing one.
SETTINGS_DIR="${SETTINGS_DIR:-$HOME/.config/cilot}"
DEFAULT_ENV_FILE="$SETTINGS_DIR/install.env"
LEGACY_ENV_FILE="$SCRIPT_DIR/install.env"

INSTALL_ENV_FILE="${INSTALL_ENV_FILE:-}"
if [[ -z "$INSTALL_ENV_FILE" ]]; then
  for candidate in "$DEFAULT_ENV_FILE" "$LEGACY_ENV_FILE"; do
    if [[ -f "$candidate" ]]; then
      INSTALL_ENV_FILE="$candidate"
      break
    fi
  done
fi

# Move a legacy file out of the repository rather than reading it from there. Leaving it
# where it is means the next re-clone silently loses the credentials and the install fails
# with no token, which is the failure this whole change exists to prevent.
if [[ "$INSTALL_ENV_FILE" == "$LEGACY_ENV_FILE" && ! -e "$DEFAULT_ENV_FILE" ]]; then
  mkdir -p "$SETTINGS_DIR"
  mv "$LEGACY_ENV_FILE" "$DEFAULT_ENV_FILE"
  chmod 600 "$DEFAULT_ENV_FILE"
  INSTALL_ENV_FILE="$DEFAULT_ENV_FILE"
  log "Moved your install.env out of the repository to $DEFAULT_ENV_FILE"
  log "It was inside the checkout, so re-cloning would have deleted it."
fi
if [[ -n "$INSTALL_ENV_FILE" ]]; then
  [[ -r "$INSTALL_ENV_FILE" ]] || die "INSTALL_ENV_FILE is not readable: $INSTALL_ENV_FILE"

  # The file holds the bot token, and `cp install.env.example` leaves it 0644. Anyone who
  # can read the token can drive the bot, so the mode is fixed here instead of trusting a
  # manual chmod that a quick start cannot guarantee. A failure means the file belongs to
  # another account: it is readable now, but the next edit or rewrite will not be, so name
  # the owner and the repair while the cause is still obvious.
  if ! chmod 600 "$INSTALL_ENV_FILE" 2>/dev/null; then
    log "WARNING: cannot set mode 600 on $INSTALL_ENV_FILE; it is not owned by $(id -un)."
    log "WARNING: repair it with: sudo chown $(id -un): $INSTALL_ENV_FILE && chmod 600 $INSTALL_ENV_FILE"
  fi

  # Sourcing a file overwrites whatever the caller exported, which would silently make the
  # file beat the environment. The documented order is environment first, so snapshot what
  # was exported and put it back afterwards. The file then acts as a set of defaults.
  declare -A exported_before=()
  while IFS= read -r -d '' entry; do
    exported_before["${entry%%=*}"]="${entry#*=}"
  done < <(env -0)

  # set -a exports what the file sets, so anything derived from it behaves the same as if
  # it had been exported in the shell.
  # shellcheck disable=SC1090
  set -a
  # shellcheck disable=SC1091
  source "$INSTALL_ENV_FILE"
  set +a

  for name in "${!exported_before[@]}"; do
    if [[ -n "${!name-}" && "${!name}" != "${exported_before[$name]}" ]]; then
      printf -v "$name" '%s' "${exported_before[$name]}"
      export "$name"
    fi
  done
  unset -v exported_before
  unset -v entry name

  log "Loaded settings from $INSTALL_ENV_FILE"
fi

# Only reached for settings that neither the environment nor the settings file provided.
TELEGRAM_BOT_TOKEN="${TELEGRAM_BOT_TOKEN:-REPLACE_WITH_TELEGRAM_BOT_TOKEN}"
TELEGRAM_ALLOWED_USER_IDS="${TELEGRAM_ALLOWED_USER_IDS:-}"
TELEGRAM_ALLOWED_USER_ID="${TELEGRAM_ALLOWED_USER_ID:-REPLACE_WITH_TELEGRAM_ALLOWED_USER_ID}"
TELEGRAM_ADMIN_USER_IDS="${TELEGRAM_ADMIN_USER_IDS:-}"
CILOT_CONFINE_ADMINS="${CILOT_CONFINE_ADMINS:-false}"
CILOT_USER_ROOT="${CILOT_USER_ROOT:-}"
# Optional: images stay unavailable until these are set, either here, through /vault, or by
# adding them later and re-running. Empty rather than a placeholder so the tool reports
# "not configured" instead of sending the literal REPLACE_WITH_ text to Cloudflare.
CF_WORKERS_AI_ACCOUNT="${CF_WORKERS_AI_ACCOUNT:-}"
CF_WORKERS_AI_TOKEN="${CF_WORKERS_AI_TOKEN:-}"
POSTIZ_MCP_URL="${POSTIZ_MCP_URL:-REPLACE_WITH_POSTIZ_MCP_URL}"
POSTIZ_MCP_TOKEN="${POSTIZ_MCP_TOKEN:-REPLACE_WITH_POSTIZ_BEARER_TOKEN}"
if [[ "${POSTIZ_MCP_URL-}" == *REPLACE_WITH* ]]; then
  POSTIZ_MCP_URL=""
fi
if [[ "${POSTIZ_MCP_TOKEN-}" == *REPLACE_WITH* ]]; then
  POSTIZ_MCP_TOKEN=""
fi
POSTFLARE_MCP_URL="${POSTFLARE_MCP_URL:-REPLACE_WITH_POSTFLARE_MCP_URL}"
POSTFLARE_MCP_TOKEN="${POSTFLARE_MCP_TOKEN:-REPLACE_WITH_POSTFLARE_BEARER_TOKEN}"
if [[ "${POSTFLARE_MCP_URL-}" == *REPLACE_WITH* ]]; then
  POSTFLARE_MCP_URL=""
fi
if [[ "${POSTFLARE_MCP_TOKEN-}" == *REPLACE_WITH* ]]; then
  POSTFLARE_MCP_TOKEN=""
fi
if [[ "${CF_WORKERS_AI_ACCOUNT-}" == *REPLACE_WITH* ]]; then
  CF_WORKERS_AI_ACCOUNT=""
fi
if [[ "${CF_WORKERS_AI_TOKEN-}" == *REPLACE_WITH* ]]; then
  CF_WORKERS_AI_TOKEN=""
fi
OPENCODE_MODEL_PROVIDER="${OPENCODE_MODEL_PROVIDER:-opencode}"
OPENCODE_MODEL_ID="${OPENCODE_MODEL_ID:-deepseek-v4.1-flash-free}"
# How strictly social post bodies are held to plain text. "plain" makes postiz_check_post
# reject any HTML tag, which is what stops tags being published as visible text on the
# channels that do not render HTML. "html" allows a small supported tag set.
# strict: plain text for social platforms, markup allowed on article targets such as
# WordPress. html: allow markup everywhere. "plain" is accepted as a former name for strict.
# Lowercased so HTML and html behave the same here and in the checker.
POSTIZ_CONTENT_FORMAT="$(printf '%s' "${POSTIZ_CONTENT_FORMAT:-strict}" | tr '[:upper:]' '[:lower:]')"
# "plain" was the name of this setting before it became per platform. Accepting it means an
# install.env written by an earlier version keeps working unchanged.
if [[ "$POSTIZ_CONTENT_FORMAT" == "plain" ]]; then
  POSTIZ_CONTENT_FORMAT="strict"
fi

# Every setting a settings file may provide. Used to guarantee that none of them can be
# left unset: the installer runs under `set -u`, and a single expansion of an unset
# variable inside a heredoc aborts the run with a bare "unbound variable" naming only a
# line number, which says nothing about which value was missing. Keeping the list in one
# place also means a new setting cannot be added to the file format and forgotten here.
INSTALLER_SETTINGS=(
  TELEGRAM_BOT_TOKEN
  TELEGRAM_ALLOWED_USER_ID
  TELEGRAM_ALLOWED_USER_IDS
  TELEGRAM_ADMIN_USER_IDS
  CILOT_CONFINE_ADMINS
  CILOT_USER_ROOT
  CF_WORKERS_AI_ACCOUNT
  CF_WORKERS_AI_TOKEN
  POSTIZ_MCP_URL
  POSTIZ_MCP_TOKEN
  POSTFLARE_MCP_URL
  POSTFLARE_MCP_TOKEN
  OPENCODE_MODEL_PROVIDER
  OPENCODE_MODEL_ID
  PAYLOAD_REPO
  PAYLOAD_BRANCH
  POSTIZ_CONTENT_FORMAT
)

# Guarantee every setting exists before anything expands one. Unset becomes empty, so a
# partial settings file is a valid input rather than a crash.
for __name in "${INSTALLER_SETTINGS[@]}"; do
  if [[ -z "${!__name+set}" ]]; then
    printf -v "$__name" '%s' ""
    export "$__name"
  fi
done
unset -v __name

# Point this at your own fork if you have one. update.sh and the bot's own
# `cilot update` both read the source recorded at install time, so a fork
# updates from the fork and never from upstream.
PAYLOAD_REPO="${PAYLOAD_REPO:-jiqiri/cilot}"
PAYLOAD_BRANCH="${PAYLOAD_BRANCH:-main}"
PAYLOAD_ARCHIVE_URL="${PAYLOAD_ARCHIVE_URL:-https://github.com/$PAYLOAD_REPO/archive/refs/heads/$PAYLOAD_BRANCH.tar.gz}"
# Add-ons to register during install. The normal path is `/addons` in Telegram, which
# needs no flag and no restart of the installer; this exists for a scripted setup.
ENABLE_ADDONS=()
INSTALL_ROOT="${INSTALL_ROOT:-$HOME/.local/share/cilot}"
OPENCODE_MAIN_BIN_DIR="${OPENCODE_MAIN_BIN_DIR:-$HOME/.opencode/bin}"
CILOT_BIN_DIR="${CILOT_BIN_DIR:-$INSTALL_ROOT/bin}"
OPENCODE_MAIN_CONFIG_DIR="${OPENCODE_MAIN_CONFIG_DIR:-$HOME/.config/opencode}"
CILOT_CONFIG_DIR="${CILOT_CONFIG_DIR:-$HOME/.config/cilot}"
OPENCODE_MAIN_DATA_DIR="${OPENCODE_MAIN_DATA_DIR:-$HOME/.local/share/opencode}"
CILOT_DATA_DIR="${CILOT_DATA_DIR:-$HOME/.local/share/cilot/opencode}"
OPENCODE_MAIN_STATE_DIR="${OPENCODE_MAIN_STATE_DIR:-$HOME/.local/state/opencode}"
CILOT_STATE_DIR="${CILOT_STATE_DIR:-$HOME/.local/state/cilot/opencode}"
OPENCODE_MAIN_CACHE_DIR="${OPENCODE_MAIN_CACHE_DIR:-$HOME/.cache/opencode}"
CILOT_CACHE_DIR="${CILOT_CACHE_DIR:-$HOME/.cache/cilot/opencode}"
# Records what this installer created in the owner's paths, so uninstall.sh can remove only
# what Cilot put there. An existing CLI, its sessions and its config are left alone.
OPENCODE_MAIN_OWNED_MARKER="$INSTALL_ROOT/opencode-main-owned"
OPENCODE_MAIN_PACKAGE_MARKER="$INSTALL_ROOT/opencode-main-package-created"
USER_SYSTEMD_DIR="${USER_SYSTEMD_DIR:-$HOME/.config/systemd/user}"
BOT_SOURCE_DIR="${BOT_SOURCE_DIR:-$INSTALL_ROOT/bot}"
OPENCODE_MAIN_URL="${OPENCODE_MAIN_URL:-http://127.0.0.1:5100}"
CILOT_URL="${CILOT_URL:-http://127.0.0.1:4096}"
# Pinned only for a fresh install. If the owner already has a CLI at
# $OPENCODE_MAIN_BIN_DIR/opencode, the installer keeps that version instead of replacing it,
# because downgrading a working CLI is worse than running a different release than we ship.
OPENCODE_MAIN_VERSION="2.0.11"
OPENCODE_MAIN_INSTALLED_VERSION="$OPENCODE_MAIN_VERSION"
# The Telegram server runs the 2.x API: the bot's V2 adapter talks to it, and the three
# tools that used to be files in `opencode/tools/` are served by the bot's own MCP server.
CILOT_VERSION="2.2.5"

require_command() { command -v "$1" >/dev/null 2>&1 || die "Required command not found: $1"; }

# The bot declares engines.node ^22.14.0 || ^23.6.0 || >=24. Distribution packages are
# routinely older than that: Debian 12 ships Node 18 and Ubuntu 22.04 ships Node 12, and
# "apt install npm" would therefore install a toolchain that fails much later with a
# confusing build error. Node is fetched from nodejs.org into INSTALL_ROOT instead, which
# needs no root, leaves the system alone, and matches how the OpenCode binaries are already
# installed below.
NODE_VERSION="${NODE_VERSION:-22.20.0}"

# Downloader used for every fetch. ensure_bootstrap_tools downgrades this to wget when
# curl has to be installed first, or cannot be installed at all.
FETCH_CMD="curl"

SUDO=""
detect_sudo() {
  SUDO=""
  [[ "$(id -u)" == "0" ]] && return 0
  if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
    SUDO="sudo -n"
    return 0
  fi
  return 1
}

# Installs packages with whichever manager the machine has. Never prompts for a password:
# sudo -n fails immediately when authentication would be required, so a machine without
# passwordless sudo reports that it needs manual setup instead of hanging on a hidden
# prompt that the user cannot see.
pkg_install() {
  detect_sudo || {
    log "No root or passwordless sudo available, cannot install: $*"
    return 1
  }
  if command -v apt-get >/dev/null 2>&1; then
    $SUDO apt-get update -qq >/dev/null 2>&1
    $SUDO DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@"
  elif command -v dnf >/dev/null 2>&1; then
    $SUDO dnf install -y -q "$@"
  elif command -v yum >/dev/null 2>&1; then
    $SUDO yum install -y -q "$@"
  elif command -v zypper >/dev/null 2>&1; then
    $SUDO zypper --non-interactive install "$@"
  elif command -v pacman >/dev/null 2>&1; then
    $SUDO pacman -Sy --noconfirm "$@"
  elif command -v apk >/dev/null 2>&1; then
    $SUDO apk add --no-cache "$@"
  elif command -v brew >/dev/null 2>&1; then
    brew install "$@"
  else
    log "No supported package manager found."
    return 1
  fi
}

# curl and tar are needed before anything can be downloaded or unpacked, so they are the
# only hard blockers. Everything else is installed without root.
ensure_bootstrap_tools() {
  local missing=() tool_name
  for tool_name in curl tar; do
    command -v "$tool_name" >/dev/null 2>&1 || missing+=("$tool_name")
  done

  if [[ ${#missing[@]} -eq 0 ]]; then
    return 0
  fi

  # Without curl there is no downloader yet, so a different one has to bootstrap the rest.
  local downloader="curl"
  if ! command -v curl >/dev/null 2>&1; then
    if command -v wget >/dev/null 2>&1; then
      log "curl is missing but wget is available, using it to bootstrap"
      downloader="wget"
    else
      pkg_install curl ca-certificates || true
      command -v curl >/dev/null 2>&1 || die "curl is missing and could not be installed. Install curl and re-run."
    fi
  fi

  if [[ ${#missing[@]} -gt 0 ]]; then
    log "Installing missing tools: ${missing[*]}"
    pkg_install "${missing[@]}" ca-certificates || true
  fi

  for tool_name in "${missing[@]}"; do
    command -v "$tool_name" >/dev/null 2>&1 || die "Could not install $tool_name. Install it manually and re-run."
  done
  command -v openssl >/dev/null 2>&1 || pkg_install openssl || true
  command -v openssl >/dev/null 2>&1 || die "openssl is required to generate the server password."
  FETCH_CMD="$downloader"
}

# This installer targets a normal user account with a user systemd session. Running it
# under sudo would set HOME to /root, so everything would install into /root's home, the
# units would be written for root's systemd, and `systemctl --user` would either fail or
# manage the wrong account. Package installs are the only part that ever needs privilege,
# and those go through sudo -n from inside the script.
refuse_root() {
  [[ "$(id -u)" == "0" ]] || return 0
  cat >&2 <<'EOF'

[installer] ERROR: do not run the installer as root.

This installs into your own home directory and registers user systemd services.
Under sudo, HOME becomes /root, so it would install there and the units would
belong to the wrong account.

Run it as your normal user:

  ./install.sh

If it needs to install system packages and passwordless sudo is not configured,
it will tell you the exact command to run first.

EOF
  exit 1
}

# better-sqlite3, which the bot depends on, has an install script of exactly
# "node-gyp rebuild" and no prebuilt-binary fallback. npm ci therefore needs a C/C++
# toolchain, make and python3 present, and node-gyp otherwise fails with a bare
# "not found: make". Minimal images and cloud defaults often ship without them.
ensure_build_toolchain() {
  local missing=() probe packages=()
  for probe in make python3; do
    command -v "$probe" >/dev/null 2>&1 || missing+=("$probe")
  done
  command -v cc >/dev/null 2>&1 || command -v gcc >/dev/null 2>&1 || missing+=("gcc")
  command -v c++ >/dev/null 2>&1 || command -v g++ >/dev/null 2>&1 || missing+=("g++")

  if [[ ${#missing[@]} -eq 0 ]]; then
    return 0
  fi

  log "Native build tools are required by better-sqlite3. Missing: ${missing[*]}"

  if command -v apt-get >/dev/null 2>&1; then
    packages=(build-essential python3)
  elif command -v dnf >/dev/null 2>&1; then
    packages=("gcc-c++" make python3)
  elif command -v yum >/dev/null 2>&1; then
    packages=("gcc-c++" make python3)
  elif command -v zypper >/dev/null 2>&1; then
    packages=("gcc-c++" make python3)
  elif command -v pacman >/dev/null 2>&1; then
    packages=(base-devel python)
  elif command -v apk >/dev/null 2>&1; then
    packages=(build-base python3)
  elif command -v brew >/dev/null 2>&1; then
    log "On macOS install the command line tools first: xcode-select --install"
    return 0
  fi

  if [[ ${#packages[@]} -gt 0 ]]; then
    log "Installing: ${packages[*]}"
    pkg_install "${packages[@]}" || log "Package install did not succeed, re-checking below."
  fi

  missing=()
  for probe in make python3; do
    command -v "$probe" >/dev/null 2>&1 || missing+=("$probe")
  done
  command -v cc >/dev/null 2>&1 || command -v gcc >/dev/null 2>&1 || missing+=("gcc")
  command -v c++ >/dev/null 2>&1 || command -v g++ >/dev/null 2>&1 || missing+=("g++")

  if [[ ${#missing[@]} -gt 0 ]]; then
    {
      echo
      echo "[installer] ERROR: npm ci cannot build better-sqlite3 without a native toolchain."
      echo "[installer] Still missing: ${missing[*]}"
      echo
      echo "This is a hard requirement, not a convenience. better-sqlite3 has no"
      echo "prebuilt binaries for its current release, the bot imports it at startup,"
      echo "and the installer is not permitted to fetch a compiler into your account."
      echo
      echo "If you can install system packages, run this and then re-run the installer:"
      echo "  Debian / Ubuntu   sudo apt-get update && sudo apt-get install -y build-essential python3"
      echo "  Fedora / RHEL     sudo dnf install -y gcc-c++ make python3"
      echo "  openSUSE           sudo zypper install gcc-c++ make python3"
      echo "  Arch               sudo pacman -S --needed base-devel python"
      echo "  Alpine             sudo apk add build-base python3"
      echo
      echo "If your account is not in the sudoers file and you cannot install packages,"
      echo "ask an administrator to install the list above, or start from an image that"
      echo "already has a compiler. There is no unprivileged workaround."
      echo
    } >&2
    exit 1
  fi
}

# Reports whether this machine can complete an install, without changing anything.
# Useful when the account cannot install system packages and you need to know in
# advance whether the installer will work at all.
preflight_check() {
  local problems=0
  local report_ok="ok" report_bad="MISSING"

  echo "[check] user account: $(id -un) (uid $(id -u))"
  if [[ "$(id -u)" == "0" ]]; then
    echo "  [$report_bad] running as root; the installer refuses this, run it as a normal user"
    problems=$((problems + 1))
  fi

  local tool_name
  for tool_name in curl tar; do
    if command -v "$tool_name" >/dev/null 2>&1; then
      echo "  [$report_ok] $tool_name: $(command -v "$tool_name")"
    else
      echo "  [$report_bad] $tool_name"
      problems=$((problems + 1))
    fi
  done

  if command -v openssl >/dev/null 2>&1; then
    echo "  [$report_ok] openssl"
  else
    echo "  [$report_bad] openssl (generates the server password)"
    problems=$((problems + 1))
  fi

  if node_is_supported; then
    echo "  [$report_ok] node $(node --version)"
  else
    echo "  [$report_bad] node >= 22 required; installer would download $NODE_VERSION"
  fi

  local missing=() probe
  for probe in make python3; do
    command -v "$probe" >/dev/null 2>&1 || missing+=("$probe")
  done
  command -v cc >/dev/null 2>&1 || command -v gcc >/dev/null 2>&1 || missing+=("gcc")
  command -v c++ >/dev/null 2>&1 || command -v g++ >/dev/null 2>&1 || missing+=("g++")
  if [[ ${#missing[@]} -eq 0 ]]; then
    echo "  [$report_ok] native toolchain (needed by better-sqlite3)"
  else
    echo "  [$report_bad] native toolchain: missing ${missing[*]}"
    problems=$((problems + 1))
  fi

  if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
    echo "  [$report_ok] user systemd session"
  else
    echo "  [$report_bad] user systemd session (systemctl --user, needs 'sudo loginctl enable-linger \$USER')"
    problems=$((problems + 1))
  fi

  if detect_sudo; then
    echo "  [$report_ok] sudo available for package installs"
  else
    echo "  [note] no passwordless sudo; the installer cannot install packages itself"
  fi

  # Bundled add-ons are optional: a bad one leaves the bot install alone, so a problem here
  # is reported as a warning rather than a blocking failure.
  local addon_root="$PAYLOAD_DIR/addons"
  if [[ ! -d "$addon_root" ]]; then
    echo "  [note] no bundled add-ons"
  elif ! command -v node >/dev/null 2>&1; then
    echo "  [note] bundled add-ons present; node is required to validate them"
  else
    local addon_dir addon_id reason bundled_version warn=0 seen=0
    bundled_version="$(node -p "require('$PAYLOAD_DIR/cilot/package.json').version" 2>/dev/null || echo 0.0.0)"
    for addon_dir in "$addon_root"/*; do
      [[ -d "$addon_dir" ]] || continue
      addon_id="$(basename "$addon_dir")"
      seen=$((seen + 1))
      if [[ ! -f "$addon_dir/addon.json" ]]; then
        echo "  [warn] add-on $addon_id: addon.json is missing"
        warn=$((warn + 1))
      elif reason="$(validate_addon_manifest "$addon_dir" "$bundled_version" 2>&1)"; then
        echo "  [$report_ok] add-on $addon_id"
      else
        echo "  [warn] add-on $addon_id: ${reason:-invalid manifest}"
        warn=$((warn + 1))
      fi
    done
    if (( seen > 0 && warn == 0 )); then
      echo "  [$report_ok] $seen bundled add-on(s) valid"
    fi
  fi

  echo
  if [[ $problems -eq 0 ]]; then
    echo "[check] ready to install"
  else
    echo "[check] $problems blocking problem(s) found"
  fi
  return 0
}

node_major() {
  command -v node >/dev/null 2>&1 || return 1
  node -p "process.versions.node.split('.')[0]" 2>/dev/null
}

node_is_supported() {
  local major
  major="$(node_major)" || return 1
  [[ "$major" =~ ^[0-9]+$ ]] || return 1
  (( major >= 22 ))
}

install_nodejs() {
  if node_is_supported; then
    log "Node $(node --version) already satisfies the required engine"
    return 0
  fi

  if command -v node >/dev/null 2>&1; then
    log "Node $(node --version 2>/dev/null || echo unknown) is older than the required ^22.14.0, replacing it"
  fi

  local asset_arch tmp target_dir
  asset_arch="$(uname -m)"
  [[ "$asset_arch" == "aarch64" || "$asset_arch" == "arm64" ]] && asset_arch="arm64"
  [[ "$asset_arch" == "x86_64" || "$asset_arch" == "amd64" ]] && asset_arch="x64"
  [[ "$asset_arch" == "x64" || "$asset_arch" == "arm64" ]] || die "No Node.js build for architecture: $(uname -m)"

  target_dir="$INSTALL_ROOT/bin"
  local node_root="$INSTALL_ROOT/node-v$NODE_VERSION"
  local archive_dir="node-v$NODE_VERSION-linux-$asset_arch"
  mkdir -p "$target_dir"

  local url="https://nodejs.org/dist/v$NODE_VERSION/$archive_dir.tar.xz"
  local tmp archive
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/opencode-node.XXXXXX")"
  archive="$tmp/node.tar.xz"

  log "Downloading Node.js $NODE_VERSION for $asset_arch"
  if [[ "$FETCH_CMD" == "wget" ]]; then
    wget -q "$url" -O "$archive" || die "Failed to download Node.js from $url"
  else
    curl -fsSL "$url" -o "$archive" || die "Failed to download Node.js from $url"
  fi

  tar -xJf "$archive" -C "$tmp" || die "Failed to unpack Node.js. Install xz-utils and re-run."

  # bin/npm and bin/npx are symlinks into ../lib/node_modules, and those entry points in
  # turn require files that sit beside them. Copying only bin/ dereferences the symlinks
  # and leaves npm as a standalone script whose relative require no longer resolves, so
  # the whole tree is copied with -a to keep the links intact.
  [[ -d "$tmp/$archive_dir" ]] || die "Unexpected Node.js archive layout: $archive_dir not found."
  rm -rf "$node_root"
  cp -a "$tmp/$archive_dir" "$node_root" || die "Failed to install Node.js into $node_root"
  rm -rf "$tmp"
  chmod 0755 "$node_root/bin/node"

  local entry
  for entry in node npm npx corepack; do
    [[ -e "$node_root/bin/$entry" ]] || continue
    ln -sfn "$node_root/bin/$entry" "$target_dir/$entry"
  done

  export PATH="$target_dir:$PATH"
  hash -r 2>/dev/null || true
  node_is_supported || die "Node.js $NODE_VERSION did not start correctly after install."
  log "Installed Node $(node --version) into $target_dir"
}

# Records the resolved settings so the next install needs no editing at all: a plain
# `git pull && ./install.sh` keeps working. An existing file is never touched, because it
# is the operator's to own and may hold values this run did not use.
write_settings_file() {
  [[ -n "$INSTALL_ENV_FILE" ]] && return 0
  [[ "${INSTALL_ENV_WRITE:-1}" == "0" ]] && return 0

  # Outside the repository, always. A file inside the checkout is destroyed by the
  # re-clone that is the normal way to pick up a fix, which loses the credentials.
  local target="$DEFAULT_ENV_FILE"
  if [[ -e "$target" ]]; then
    log "Keeping your existing $target"
    return 0
  fi

  mkdir -p "$SETTINGS_DIR"
  {
    echo "# Settings for install.sh. Stored outside the repository, so pulling or re-cloning"
    echo "# new source never conflicts with your credentials and never loses them."
    echo "# Rewrite any value here and re-run ./install.sh to apply it."
    echo
    echo "TELEGRAM_BOT_TOKEN=${TELEGRAM_BOT_TOKEN-}"
    echo "TELEGRAM_ALLOWED_USER_ID=${TELEGRAM_ALLOWED_USER_ID-}"
    if [[ -n "${TELEGRAM_ALLOWED_USER_IDS:-}" ]]; then
      echo "TELEGRAM_ALLOWED_USER_IDS=${TELEGRAM_ALLOWED_USER_IDS-}"
    fi
    echo "TELEGRAM_ADMIN_USER_IDS=${TELEGRAM_ADMIN_USER_IDS-}"
    echo "CILOT_CONFINE_ADMINS=${CILOT_CONFINE_ADMINS-}"
    echo "CILOT_USER_ROOT=${CILOT_USER_ROOT-}"
    echo "CF_WORKERS_AI_ACCOUNT=${CF_WORKERS_AI_ACCOUNT-}"
    echo "CF_WORKERS_AI_TOKEN=${CF_WORKERS_AI_TOKEN-}"
    if [[ -n "${POSTIZ_MCP_URL:-}" ]]; then
      echo "POSTIZ_MCP_URL=${POSTIZ_MCP_URL-}"
    fi
    if [[ -n "${POSTIZ_MCP_TOKEN:-}" ]]; then
      echo "POSTIZ_MCP_TOKEN=${POSTIZ_MCP_TOKEN-}"
    fi
    if [[ -n "${POSTFLARE_MCP_URL:-}" ]]; then
      echo "POSTFLARE_MCP_URL=${POSTFLARE_MCP_URL-}"
    fi
    if [[ -n "${POSTFLARE_MCP_TOKEN:-}" ]]; then
      echo "POSTFLARE_MCP_TOKEN=${POSTFLARE_MCP_TOKEN-}"
    fi
    echo "# strict: social copy is plain text, WordPress may use markup. html: markup everywhere."
    echo "POSTIZ_CONTENT_FORMAT=${POSTIZ_CONTENT_FORMAT-}"
    echo "OPENCODE_MODEL_PROVIDER=${OPENCODE_MODEL_PROVIDER-}"
    echo "OPENCODE_MODEL_ID=${OPENCODE_MODEL_ID-}"
    echo "PAYLOAD_REPO=${PAYLOAD_REPO-}"
    echo "PAYLOAD_BRANCH=${PAYLOAD_BRANCH-}"
  } >"$target"
  chmod 600 "$target"
  log "Wrote $target (mode 600) so future installs need no edits."
}

# Everything the first run cannot invent. Images, publishing and the default model are
# optional: each one already fails with a hint from inside the bot, and /vault can store the
# credential later without touching this file.
ASKED_SETTING_KEYS=()

print_setup_contract() {
  log "Setup needs two values; everything else is optional and can be configured later."
  log "  TELEGRAM_BOT_TOKEN        from @BotFather"
  log "  TELEGRAM_ALLOWED_USER_ID  your numeric Telegram id (also the admin)"
  log "Optional, now or later: CF_WORKERS_AI_ACCOUNT/TOKEN (images),"
  log "  POSTIZ_MCP_URL/TOKEN (publishing), POSTFLARE_MCP_URL/TOKEN (publishing),"
  log "  OPENCODE_MODEL_PROVIDER/ID (default model)."
  log "Settings file: ${INSTALL_ENV_FILE:-$DEFAULT_ENV_FILE}"
}

# Only prompts when a terminal is attached and the value is missing, so a piped or scripted
# install still fails with a message instead of blocking on a read. The token is read hidden
# and never echoed; it reaches the file through printf, not through argv, so `ps` never sees it.
collect_required_settings() {
  [[ -t 0 && -t 1 ]] || return 0

  if [[ "${TELEGRAM_BOT_TOKEN-}" == REPLACE_WITH_* || -z "${TELEGRAM_BOT_TOKEN-}" ]]; then
    local token
    printf '[installer] Telegram bot token (input hidden): ' >&2
    # `read -s` turns echo off, but a paste can reach the screen before that applies, and the
    # terminal keeps it in scrollback. Clear the screen and the scrollback, then reprint the
    # essentials, so the token is not left anywhere the operator (or someone behind them) can
    # page back to. Nothing above is worth more than the token staying private.
    if IFS= read -rs token; then
      if [[ -n "$token" ]]; then
        printf '\033[2J\033[3J\033[H' >&2
        printf '[installer] Bot token received (hidden).\n' >&2
        printf '[installer] Required: TELEGRAM_BOT_TOKEN (saved), TELEGRAM_ALLOWED_USER_ID.\n' >&2
        printf '[installer] Settings file: %s\n' "${INSTALL_ENV_FILE:-$DEFAULT_ENV_FILE}" >&2
        TELEGRAM_BOT_TOKEN="$token"
        ASKED_SETTING_KEYS+=(TELEGRAM_BOT_TOKEN)
      else
        printf '\r\033[2K[installer] No token entered.\n' >&2
      fi
    else
      printf '\r\033[2K\n' >&2
    fi
    unset token
  fi

  if [[ ! "${TELEGRAM_ALLOWED_USER_ID-}" =~ ^[0-9]+(,[0-9]+)*$ ]]; then
    local user_id
    printf '[installer] Telegram user id (numeric, from @userinfobot): ' >&2
    if IFS= read -r user_id && [[ "$user_id" =~ ^[0-9]+$ ]]; then
      TELEGRAM_ALLOWED_USER_ID="$user_id"
      ASKED_SETTING_KEYS+=(TELEGRAM_ALLOWED_USER_ID)
    fi
    unset user_id
  fi
}

# Replace one assignment in an existing file without touching comments or unrelated keys.
# The value travels through printf from shell memory, never as a command argument, so a token
# typed at the prompt cannot show up in `ps`. The temporary file is created under umask 077
# so it is never briefly group- or world-readable.
replace_settings_key() {
  local file="$1" key="$2" value="$3" line found=0
  local tmp="$file.tmp"
  (
    umask 077
    while IFS= read -r line || [[ -n "$line" ]]; do
      if [[ "$line" =~ ^[[:space:]]*${key}= ]]; then
        printf '%s=%s\n' "$key" "$value"
        found=1
      else
        printf '%s\n' "$line"
      fi
    done <"$file"
    if [[ "$found" == "0" ]]; then
      printf '%s=%s\n' "$key" "$value"
    fi
  ) >"$tmp"
  mv "$tmp" "$file"
  chmod 600 "$file"
}

# The file is never rewritten when it already exists, so values typed at the prompt are
# written back one key at a time. This keeps an install that was interrupted by a missing
# token from needing a manual edit on the second run.
persist_asked_settings() {
  [[ ${#ASKED_SETTING_KEYS[@]} -gt 0 ]] || return 0
  # With no file at resolution time, write_settings_file has just seeded one from these very
  # values; rewriting would be redundant.
  [[ -n "$INSTALL_ENV_FILE" ]] || return 0
  local file="$INSTALL_ENV_FILE" key
  for key in "${ASKED_SETTING_KEYS[@]}"; do
    replace_settings_key "$file" "$key" "${!key}"
  done
  ASKED_SETTING_KEYS=()
}

# One id is enough for the single-account install the quick start describes. If only a list
# was given, its first entry becomes the singular primary id; if no admin list was given, that
# same id is the admin, so an unset variable does not silently demote the only account to
# standard. An explicit TELEGRAM_ADMIN_USER_IDS always wins.
resolve_primary_ids() {
  if [[ "${TELEGRAM_ALLOWED_USER_ID-}" == REPLACE_WITH_* || -z "${TELEGRAM_ALLOWED_USER_ID-}" ]]; then
    if [[ -n "${TELEGRAM_ALLOWED_USER_IDS//[[:space:]]/}" ]]; then
      TELEGRAM_ALLOWED_USER_ID="${TELEGRAM_ALLOWED_USER_IDS%%,*}"
    fi
  fi

  local primary="${TELEGRAM_ALLOWED_USER_ID%%,*}"
  primary="${primary//[[:space:]]/}"
  if [[ -z "${TELEGRAM_ADMIN_USER_IDS//[[:space:]]/}" && "$primary" =~ ^[0-9]+$ ]]; then
    TELEGRAM_ADMIN_USER_IDS="$primary"
  fi
}

validate_placeholders() {
  local name value
  for name in TELEGRAM_BOT_TOKEN TELEGRAM_ALLOWED_USER_ID; do
    value="${!name}"
    if [[ "$value" == REPLACE_WITH_* ]]; then
      die "$name is still the placeholder in ${INSTALL_ENV_FILE:-$DEFAULT_ENV_FILE}. Edit that file and replace it, or export a real value for this run. See README.md 'Settings and credentials'."
    fi
    [[ -n "$value" ]] || die "$name cannot be empty. Put it in ${INSTALL_ENV_FILE:-$DEFAULT_ENV_FILE}, or export it for this run."
  done
  # Either variable takes one id or a comma separated list. Accepting a list in the
  # original variable is the point: putting several ids in TELEGRAM_ALLOWED_USER_ID is the
  # obvious thing to try, and rejecting it just sent people to the second variable.
  local id_csv ids_csv
  id_csv="$(printf '%s' "${TELEGRAM_ALLOWED_USER_ID-}" | tr -d '[:space:]')"
  ids_csv="$(printf '%s' "${TELEGRAM_ALLOWED_USER_IDS:-}" | tr -d '[:space:]')"
  [[ "$id_csv" =~ ^[0-9]+(,[0-9]+)*$ ]] || die "TELEGRAM_ALLOWED_USER_ID must be digits, or digits separated by commas for several accounts, for example 11111111 or 11111111,22222222. Got: ${TELEGRAM_ALLOWED_USER_ID-}"
  if [[ -n "$ids_csv" ]]; then
    [[ "$ids_csv" =~ ^[0-9]+(,[0-9]+)*$ ]] || die "TELEGRAM_ALLOWED_USER_IDS must be digits separated by commas, for example 11111111,22222222. Got: $ids_csv"
  fi
  local admin_csv
  admin_csv="$(printf '%s' "${TELEGRAM_ADMIN_USER_IDS-}" | tr -d '[:space:]')"
  if [[ -n "$admin_csv" ]]; then
    [[ "$admin_csv" =~ ^[0-9]+(,[0-9]+)*$ ]] || die "TELEGRAM_ADMIN_USER_IDS must be digits separated by commas, for example 99999999. Got: $admin_csv"
  fi
  if [[ "${CILOT_CONFINE_ADMINS-}" != "true" && "${CILOT_CONFINE_ADMINS-}" != "false" ]]; then
    die "CILOT_CONFINE_ADMINS must be true or false, got: ${CILOT_CONFINE_ADMINS-<empty>}"
  fi
  if [[ -n "${CILOT_USER_ROOT-}" && "${CILOT_USER_ROOT-}" != /* ]]; then
    die "CILOT_USER_ROOT must be an absolute path, got: ${CILOT_USER_ROOT-}"
  fi
  if [[ -n "${POSTIZ_MCP_URL-}" || -n "${POSTIZ_MCP_TOKEN-}" ]]; then
    [[ -n "${POSTIZ_MCP_URL-}" && -n "${POSTIZ_MCP_TOKEN-}" ]] || die "Set both POSTIZ_MCP_URL and POSTIZ_MCP_TOKEN, or leave both as placeholders."
    [[ "${POSTIZ_MCP_URL-}" =~ ^https?:// ]] || die "POSTIZ_MCP_URL must be an absolute http(s) URL."
  fi
  if [[ -n "${POSTFLARE_MCP_URL-}" || -n "${POSTFLARE_MCP_TOKEN-}" ]]; then
    [[ -n "${POSTFLARE_MCP_URL-}" && -n "${POSTFLARE_MCP_TOKEN-}" ]] || die "Set both POSTFLARE_MCP_URL and POSTFLARE_MCP_TOKEN, or leave both as placeholders."
    [[ "${POSTFLARE_MCP_URL-}" =~ ^https?:// ]] || die "POSTFLARE_MCP_URL must be an absolute http(s) URL."
  fi
  if [[ "${POSTIZ_CONTENT_FORMAT-}" != "strict" && "${POSTIZ_CONTENT_FORMAT-}" != "html" ]]; then
    die "POSTIZ_CONTENT_FORMAT must be strict or html, got: ${POSTIZ_CONTENT_FORMAT-<empty>}. strict keeps social copy as plain text and allows markup on WordPress."
  fi
}

check_platform() {
  [[ "$(uname -s)" == "Linux" ]] || die "This installer currently supports Linux user services only."
  [[ "$(uname -m)" == "aarch64" || "$(uname -m)" == "x86_64" || "$(uname -m)" == "arm64" ]] || die "Unsupported CPU architecture: $(uname -m)"
  command -v systemctl >/dev/null 2>&1 || die "systemctl is required."
  systemctl --user show-environment >/dev/null 2>&1 || die "A user systemd session is required. Log in and enable lingering for your user first."
}

# The CLI keeps a detached opencode-pty daemon alive so terminals survive a service
# restart. That daemon speaks a versioned protocol, so one left behind by an older
# release makes the new service fail at boot with "opencode-pty protocol mismatch".
# Stop the managed service and any registered PTY daemon before the binary changes.
stop_previous_cli_runtime() {
  local destination="$1" state_dir reg pid pids=() alive pid_file
  state_dir="${XDG_STATE_HOME:-$HOME/.local/state}/opencode/pty"
  [[ -d "$state_dir" ]] || return 0
  log "Stopping the running OpenCode CLI before replacing $destination"
  if [[ -x "$destination" ]]; then
    "$destination" service stop >/dev/null 2>&1 || true
  fi
  # Older builds can leave the managed service behind even after `service stop`, and that
  # service would respawn its own PTY daemon. Stop the pid it recorded as well.
  reg="${state_dir%/pty}/service.json"
  if [[ -f "$reg" ]]; then
    pid="$(grep -o '"pid"[[:space:]]*:[[:space:]]*[0-9][0-9]*' "$reg" | head -n 1 | grep -o '[0-9][0-9]*$' || true)"
    if [[ -n "$pid" && -r "/proc/$pid/comm" ]] && grep -qx 'opencode' "/proc/$pid/comm"; then
      kill "$pid" 2>/dev/null || true
      pids+=("$pid")
    fi
  fi
  for reg in "$state_dir"/*/service.json; do
    [[ -f "$reg" ]] || continue
    pid="$(grep -o '"pid"[[:space:]]*:[[:space:]]*[0-9][0-9]*' "$reg" | head -n 1 | grep -o '[0-9][0-9]*$' || true)"
    [[ -n "$pid" ]] || continue
    pid_file="/proc/$pid/comm"
    [[ -r "$pid_file" ]] || continue
    grep -qx 'opencode-pty' "$pid_file" || continue
    kill "$pid" 2>/dev/null || true
    pids+=("$pid")
  done
  # A daemon can outlive its registration, so also match the runtime directory it was
  # spawned with. The directory is per install, so this cannot touch Cilot's own daemon.
  if command -v pkill >/dev/null 2>&1; then
    pkill -f -- "--runtime-dir $state_dir/" 2>/dev/null || true
  fi
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    alive=0
    for pid in ${pids[@]+"${pids[@]}"}; do
      kill -0 "$pid" 2>/dev/null && alive=1
    done
    if ((alive == 0)); then break; fi
    sleep 0.2
  done
  for pid in ${pids[@]+"${pids[@]}"}; do
    kill -9 "$pid" 2>/dev/null || true
  done
  rm -rf "$state_dir"
}

opencode_version_of() {
  "$1" --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1 || true
}

install_opencode_binary() {
  local version="$1" destination="$2" url tmp asset_arch asset_suffix=""
  mkdir -p "$(dirname "$destination")"
  if [[ -x "$destination" ]] && "$destination" --version 2>/dev/null | grep -q "$version"; then
    log "OpenCode $version already installed at $destination"
    return
  fi
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/opencode-install.XXXXXX")"
  asset_arch="$(uname -m)"
  [[ "$asset_arch" == "aarch64" ]] && asset_arch="arm64"
  [[ "$asset_arch" == "x86_64" ]] && asset_arch="x64"
  if [[ "$asset_arch" == "x64" ]] && ! grep -qwi avx2 /proc/cpuinfo 2>/dev/null; then
    asset_suffix="-baseline"
  fi
  if [[ "$asset_arch" == "x64" ]] && ldd --version 2>&1 | grep -qi musl; then
    asset_suffix="-musl"
  fi
  if [[ "$asset_arch" == "arm64" ]] && ldd --version 2>&1 | grep -qi musl; then
    asset_suffix="-musl"
  fi
  if [[ "$version" == "2.0.11" ]]; then
    url="https://opencode.ai/files/bin/$version/opencode-linux-$asset_arch$asset_suffix.tar.gz"
  else
    url="https://github.com/anomalyco/opencode/releases/download/v$version/opencode-linux-$asset_arch$asset_suffix.tar.gz"
  fi
  log "Downloading OpenCode $version"
  if [[ "$FETCH_CMD" == "wget" ]]; then
    wget -q "$url" -O "$tmp/opencode.tar.gz"
  else
    curl -fsSL "$url" -o "$tmp/opencode.tar.gz"
  fi
  tar -xzf "$tmp/opencode.tar.gz" -C "$tmp"
  install -m 0755 "$tmp/opencode" "$destination"
  rm -rf "$tmp"
  "$destination" --version | grep -q "$version" || die "Downloaded OpenCode version check failed."
}

# The owner's terminal CLI is not ours to downgrade. Replacing a working 2.3.2 with the
# pinned 2.0.11 also left the newer PTY daemon behind, and the new service then failed with
# a protocol mismatch. Only install the pin when no CLI exists yet (or the existing one
# cannot report a version), and only then clear the runtime of whatever came before.
install_main_opencode() {
  local destination="$OPENCODE_MAIN_BIN_DIR/opencode" current="" owned=""
  if [[ -x "$destination" ]]; then
    current="$(opencode_version_of "$destination")"
    if [[ -n "$current" ]]; then
      OPENCODE_MAIN_INSTALLED_VERSION="$current"
      if [[ -f "$OPENCODE_MAIN_OWNED_MARKER" ]]; then
        owned="$(cat "$OPENCODE_MAIN_OWNED_MARKER" 2>/dev/null || true)"
        if [[ "$owned" != "$current" ]]; then
          # The owner replaced the binary after we installed it; it is theirs now.
          rm -f "$OPENCODE_MAIN_OWNED_MARKER"
        fi
      fi
      if [[ "$current" == "$OPENCODE_MAIN_VERSION" ]]; then
        log "OpenCode $current already installed at $destination"
      else
        log "Keeping the existing OpenCode $current at $destination; not replacing it with $OPENCODE_MAIN_VERSION"
      fi
      return 0
    fi
  fi
  stop_previous_cli_runtime "$destination"
  install_opencode_binary "$OPENCODE_MAIN_VERSION" "$destination"
  OPENCODE_MAIN_INSTALLED_VERSION="$OPENCODE_MAIN_VERSION"
  mkdir -p "$INSTALL_ROOT"
  printf '%s\n' "$OPENCODE_MAIN_VERSION" >"$OPENCODE_MAIN_OWNED_MARKER"
}

# A private repository answers 404 on github.com/OWNER/REPO/archive/... before it looks at
# any credential, and that path does not accept a token header at all. codeload does, so the
# URL is rewritten and the token is sent only there.
#
# The token comes from an explicit environment variable, a token file in the install root,
# or the credential store git itself uses — the last so a machine that can push can also
# install, without a second copy of the same secret.
github_token() {
  local token="${CILOT_GITHUB_TOKEN:-${GITHUB_TOKEN:-}}"
  if [[ -n "$token" ]]; then
    printf '%s' "$token"
    return
  fi
  if [[ -f "$INSTALL_ROOT/github-token" ]]; then
    token="$(sed -n '1p' "$INSTALL_ROOT/github-token")"
    if [[ -n "$token" ]]; then
      printf '%s' "$token"
      return
    fi
  fi
  if [[ -f "$HOME/.git-credentials" ]]; then
    token="$(sed -n 's|^https://[^:]*:\([^@]*\)@github\.com$|\1|p' "$HOME/.git-credentials" | head -n 1)"
    if [[ -n "$token" ]]; then
      printf '%s' "$token"
    fi
  fi
}

authenticated_url() {
  local url="$1"
  if [[ "$url" =~ ^https://github\.com/([^/]+)/([^/]+)/archive/refs/(heads|tags)/(.+)\.tar\.gz$ ]]; then
    printf 'https://codeload.github.com/%s/%s/tar.gz/refs/%s/%s' \
      "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" "${BASH_REMATCH[4]}"
    return
  fi
  printf '%s' "$url"
}

fetch_payload_archive() {
  local destination="$1" token target
  token="$(github_token)"
  target="$PAYLOAD_ARCHIVE_URL"
  if [[ -n "$token" ]]; then
    target="$(authenticated_url "$PAYLOAD_ARCHIVE_URL")"
  fi

  if [[ "$FETCH_CMD" == "wget" ]]; then
    if [[ -n "$token" ]]; then
      local rc
      rc="$(mktemp)"
      chmod 600 "$rc"
      printf 'header = Authorization: Bearer %s\n' "$token" >"$rc"
      WGETRC="$rc" wget -q "$target" -O "$destination"
      rm -f "$rc"
    else
      wget -q "$target" -O "$destination"
    fi
  else
    require_command curl
    if [[ -n "$token" ]]; then
      # Through stdin: a command-line argument is visible in `ps` to every user.
      printf 'header = "Authorization: Bearer %s"\n' "$token" | curl -fsSL -K - "$target" -o "$destination"
    else
      curl -fsSL "$target" -o "$destination"
    fi
  fi
}

copy_payload() {
  if [[ ! -d "$PAYLOAD_DIR/cilot" ]]; then
    require_command tar
    local archive_dir extracted_dir
    archive_dir="$(mktemp -d "${TMPDIR:-/tmp}/opencode-payload.XXXXXX")"
    fetch_payload_archive "$archive_dir/installer.tar.gz"
    tar -xzf "$archive_dir/installer.tar.gz" -C "$archive_dir"
    extracted_dir="$(find "$archive_dir" -mindepth 1 -maxdepth 1 -type d -name 'cilot-*' -print -quit)"
    [[ -n "$extracted_dir" ]] || die "Could not locate the downloaded installer payload."
    PAYLOAD_DIR="$extracted_dir/payload"
    rm -rf "$archive_dir"
  fi
  [[ -d "$PAYLOAD_DIR/cilot" ]] || die "Installer payload is missing: $PAYLOAD_DIR/cilot"
  mkdir -p "$INSTALL_ROOT"

  # Where updates come from, recorded once at install time. The bot's update command
  # prefers this over its own compiled-in default, so a fork never pulls upstream.
  cat >"$INSTALL_ROOT/payload-source.txt" <<EOF
repo=${PAYLOAD_REPO-}
branch=${PAYLOAD_BRANCH-}
url=$PAYLOAD_ARCHIVE_URL
EOF
  chmod 644 "$INSTALL_ROOT/payload-source.txt"
  log "Installing the Cilot agent source"

  # settings.json and user-access.json are bot state, not deployment output. In sources
  # mode the bot resolves its app home from its working directory, so settings.json holds
  # the active persona, the dismissed projects, the selected project and session, and any
  # scheduled tasks; user-access.json holds the admin's /access elevation switch.
  # Wiping them on every re-run silently threw that state away, so both are carried across.
  local preserved_settings=""
  local preserved_access=""
  if [[ -f "$BOT_SOURCE_DIR/settings.json" ]]; then
    preserved_settings="$(mktemp "${TMPDIR:-/tmp}/opencode-settings.XXXXXX")"
    cp -a "$BOT_SOURCE_DIR/settings.json" "$preserved_settings"
  fi
  if [[ -f "$BOT_SOURCE_DIR/user-access.json" ]]; then
    preserved_access="$(mktemp "${TMPDIR:-/tmp}/opencode-user-access.XXXXXX")"
    cp -a "$BOT_SOURCE_DIR/user-access.json" "$preserved_access"
  fi

  rm -rf "$BOT_SOURCE_DIR"
  mkdir -p "$BOT_SOURCE_DIR"
  cp -a "$PAYLOAD_DIR/cilot/." "$BOT_SOURCE_DIR/"
  rm -rf "$BOT_SOURCE_DIR/node_modules" "$BOT_SOURCE_DIR/dist" "$BOT_SOURCE_DIR/logs" "$BOT_SOURCE_DIR/.env" "$BOT_SOURCE_DIR/settings.json" "$BOT_SOURCE_DIR/settings.json.bak" "$BOT_SOURCE_DIR/user-access.json"

  if [[ -n "$preserved_settings" ]]; then
    cp -a "$preserved_settings" "$BOT_SOURCE_DIR/settings.json"
    rm -f "$preserved_settings"
    log "Preserved existing bot settings"
  fi
  if [[ -n "$preserved_access" ]]; then
    cp -a "$preserved_access" "$BOT_SOURCE_DIR/user-access.json"
    rm -f "$preserved_access"
    chmod 600 "$BOT_SOURCE_DIR/user-access.json"
    log "Preserved existing access switch state"
  fi

  local npm_log="$INSTALL_ROOT/npm-install.log"
  mkdir -p "$INSTALL_ROOT"
  if ! (cd "$BOT_SOURCE_DIR" && npm ci --no-audit --no-fund) >"$npm_log" 2>&1; then
    # node-gyp output runs to hundreds of lines and buries the cause, so surface the
    # signal instead of dumping all of it.
    local hint=""
    grep -q 'not found: make' "$npm_log" && hint="make is missing"
    grep -q 'not found: g++\|not found: c++' "$npm_log" && hint="a C++ compiler is missing"
    grep -q 'not found: gcc\|not found: cc' "$npm_log" && hint="a C compiler is missing"
    grep -q 'Could not find python' "$npm_log" && hint="python3 is missing"
    grep -qE 'EACCES|Permission denied' "$npm_log" && hint="permission denied"
    {
      echo
      echo "[installer] ERROR: npm ci failed while building native modules."
      [[ -n "$hint" ]] && echo "[installer] Likely cause: $hint"
      echo "[installer] Full log: $npm_log"
      echo "[installer] Last lines:"
      tail -n 15 "$npm_log" | sed 's/^/[installer]   /'
      echo
    } >&2
    exit 1
  fi
  rm -f "$npm_log"

  if ! (cd "$BOT_SOURCE_DIR" && npm run build) >"$npm_log" 2>&1; then
    {
      echo
      echo "[installer] ERROR: building the Cilot agent failed."
      echo "[installer] Full log: $npm_log"
      tail -n 20 "$npm_log" | sed 's/^/[installer]   /'
      echo
    } >&2
    exit 1
  fi
  rm -f "$npm_log"
  log "Cilot agent built"
}

write_runtime_files() {
  local telegram_env main_env cloudflare_env postflare_env telegram_server_env
  telegram_env="$BOT_SOURCE_DIR/.env"
  main_env="$INSTALL_ROOT/opencode-main.env"
  cloudflare_env="$INSTALL_ROOT/opencode-cloudflare.env"
  postflare_env="$INSTALL_ROOT/opencode-postflare.env"
  telegram_server_env="$INSTALL_ROOT/server.env"

  umask 077

  # The main and Telegram env files must share one password, so the value is generated
  # once up front and interpolated into both. Previously the Telegram env read it back
  # with a command substitution inside an unquoted heredoc whose quotes were backslash
  # escaped. A backslash before a double quote is not an escape in a heredoc, so awk
  # compared against the literal text "OPENCODE_SERVER_PASSWORD" and was handed a path
  # wrapped in literal quote characters. Both failures are silent, and the bot env ended
  # up with an empty password on every fresh install.
  local main_password
  main_password="$(openssl rand -hex 32)"
  [[ -n "$main_password" ]] || die "openssl failed to generate the server password."

  cat >"$main_env" <<EOF
OPENCODE_SERVER_USERNAME=opencode
OPENCODE_SERVER_PASSWORD=$main_password
EOF

  cat >"$telegram_env" <<EOF
TELEGRAM_BOT_TOKEN=${TELEGRAM_BOT_TOKEN-}
TELEGRAM_ALLOWED_USER_ID=${TELEGRAM_ALLOWED_USER_ID-}
TELEGRAM_ALLOWED_USER_IDS=${TELEGRAM_ALLOWED_USER_IDS-}
TELEGRAM_ADMIN_USER_IDS=${TELEGRAM_ADMIN_USER_IDS-}
CILOT_CONFINE_ADMINS=${CILOT_CONFINE_ADMINS-}
CILOT_USER_ROOT=${CILOT_USER_ROOT-}
OPENCODE_API_URL=$CILOT_URL
# The bot speaks the 2.x API and adapts it to the event shapes the Telegram UI expects.
OPENCODE_API_FLAVOR=v2
# The /vault menu restarts this unit so a new env secret reaches the agent.
OPENCODE_SERVER_UNIT=cilot-server.service
OPENCODE_SERVER_USERNAME=opencode
OPENCODE_SERVER_PASSWORD=$main_password
OPENCODE_MODEL_PROVIDER=${OPENCODE_MODEL_PROVIDER-}
OPENCODE_MODEL_ID=${OPENCODE_MODEL_ID-}
BOT_LOCALE=vi
# "/" is the OpenCode server's default working directory and always shows up in
# /projects as the whole filesystem. Hiding it keeps the agent from running at the
# root when a real project is available. Add more paths, comma separated, to hide
# those too.
PROJECTS_EXCLUDED_PATHS=/
OPEN_BROWSER_ROOTS=$HOME
LOG_LEVEL=info
# Projects can also be hidden from the /projects menu, which stores the path in
# settings.dismissedProjects. Hiding is applied when the list is read, not by
# deleting the session-cache entry, because that cache is rebuilt from the
# OpenCode server on every ready refresh.
EOF
  cat >"$cloudflare_env" <<EOF
CF_WORKERS_AI_ACCOUNT=${CF_WORKERS_AI_ACCOUNT-}
CF_WORKERS_AI_TOKEN=${CF_WORKERS_AI_TOKEN-}
EOF
  if [[ -n "${POSTIZ_MCP_TOKEN:-}" && -n "${POSTIZ_MCP_URL:-}" ]]; then
    local postiz_api_url="${POSTIZ_MCP_URL%/mcp}"
    cat >"$INSTALL_ROOT/opencode-postiz.env" <<EOF
POSTIZ_MCP_TOKEN=${POSTIZ_MCP_TOKEN-}
# Read by postiz_check_post at runtime, so changing it needs no rebuild.
POSTIZ_CONTENT_FORMAT=${POSTIZ_CONTENT_FORMAT-}
# postiz_upload_image does its own filesystem read, which OpenCode's permission rules do not
# cover, so it is confined to the generated-images directory. Without this it would accept
# any absolute path the model named.
POSTIZ_UPLOAD_ALLOWED_ROOTS=${OPENCODE_IMAGE_DIR:-$CILOT_DATA_DIR/opencode-generated-images}
POSTIZ_MCP_URL=${POSTIZ_MCP_URL-}
POSTIZ_API_URL=$postiz_api_url
EOF
  else
    : >"$INSTALL_ROOT/opencode-postiz.env"
  fi
  chmod 600 "$INSTALL_ROOT/opencode-postiz.env"
  if [[ -n "${POSTFLARE_MCP_TOKEN:-}" && -n "${POSTFLARE_MCP_URL:-}" ]]; then
    cat >"$postflare_env" <<EOF
POSTFLARE_MCP_TOKEN=${POSTFLARE_MCP_TOKEN-}
POSTFLARE_MCP_URL=${POSTFLARE_MCP_URL-}
# postflare_upload_image reads local files itself, so it is confined to the
# generated-images directory instead of accepting any absolute path the model names.
POSTFLARE_UPLOAD_ALLOWED_ROOTS=${OPENCODE_IMAGE_DIR:-$CILOT_DATA_DIR/opencode-generated-images}
EOF
  else
    : >"$postflare_env"
  fi
  chmod 600 "$postflare_env"
  cat >"$telegram_server_env" <<EOF
OPENCODE_SERVER_USERNAME=opencode
OPENCODE_SERVER_PASSWORD=$(awk -F= '$1=="OPENCODE_SERVER_PASSWORD" {print $2}' "$main_env")
# The vault the /vault menu writes. Both the bot and the MCP server resolve the same
# files, so a secret entered in Telegram reaches the tool that needs it.
SECRETS_FILE=$CILOT_CONFIG_DIR/secrets.json
SECRETS_ENV_FILE=$CILOT_CONFIG_DIR/secrets.env
# Add-on roots. The bot lists manifests from the first, reads policy and profiles from the
# second, and the add-on itself writes its cursor and audit log under the third.
CILOT_ADDON_ROOT=$INSTALL_ROOT/addons
CILOT_ADDON_CONFIG_ROOT=$CILOT_CONFIG_DIR/addons
CILOT_ADDON_STATE_ROOT=${XDG_STATE_HOME:-$HOME/.local/state}/cilot/addons
CILOT_OPENCODE_CONFIG=$CILOT_CONFIG_DIR/opencode/opencode.jsonc
CILOT_AGENTS_DIR=$CILOT_CONFIG_DIR/opencode/agents
OPENCODE_SERVER_UNIT=cilot-server.service
EOF
  chmod 600 "$telegram_env" "$main_env" "$cloudflare_env" "$postflare_env" "$telegram_server_env"
  unset OPENCODE_SERVER_PASSWORD
}

install_personas() {
  local telegram_root="$CILOT_CONFIG_DIR/opencode"
  local src="$PAYLOAD_DIR/personas"
  [[ -d "$src" ]] || return 0
  mkdir -p "$telegram_root/personas"

  # Personas are personal data, not deployment artefacts. The payload holds starter
  # templates; anything the user has already created or edited in the live library
  # is left untouched, so re-running the installer never clobbers their voice.
  local seeded=0
  local template
  for template in "$src"/*.md; do
    [[ -e "$template" ]] || continue
    local target="$telegram_root/personas/$(basename "$template")"
    if [[ -e "$target" ]]; then
      log "Persona exists, keeping your copy: $(basename "$template")"
      continue
    fi
    cp "$template" "$target"
    seeded=$((seeded + 1))
  done

  # `instructions` is the hook that puts the active persona into the system prompt.
  # The path must be resolvable by the OpenCode server: a relative entry is globbed
  # from the session working directory, not the config dir, so a home-relative path
  # is used instead.
  # Strip $HOME so the reference is a clean "~/.config/...". Prefixing the absolute path
  # directly produced "~//home/user/...", which happens to resolve but is not the path the
  # documentation and the error messages show.
  local persona_ref="~/${telegram_root#"$HOME"/}/PERSONA.md"
  # Only create the overlay when absent. It holds the active persona, which the bot
  # rewrites on every switch, so truncating it here would reset the chosen voice.
  if [[ ! -e "$telegram_root/PERSONA.md" ]]; then
    : >"$telegram_root/PERSONA.md"
    chmod 600 "$telegram_root/PERSONA.md"
  fi
  if compgen -G "$telegram_root/personas/*.md" >/dev/null; then
    chmod 644 "$telegram_root/personas"/*.md
  fi

  # Wire the hook only when it is missing. The address needs a delimited regex, and the
  # pattern and replacement both contain slashes, so the substitution uses `#` as its
  # delimiter; the previous
  # spelling had an empty pattern and a malformed address, which made sed fail and, under
  # `set -e`, aborted the install here without ever adding the hook.
  local config_file="$telegram_root/opencode.jsonc"
  if [[ -f "$config_file" ]] \
    && ! grep -q '"instructions"' "$config_file" \
    && grep -q '"\$schema"' "$config_file"; then
    if ! sed -i '0,/"\$schema"/{s#"\$schema": "https://opencode.ai/config.json",#"\$schema": "https://opencode.ai/config.json",\n  "instructions": ["'"$persona_ref"'"],#}' "$config_file"; then
      die "Could not add the persona hook to $config_file. Add it by hand:\n  \"instructions\": [\"$persona_ref\"],"
    fi
    if ! grep -q '"instructions"' "$config_file"; then
      die "Added the persona hook to $config_file but it is not there. Add it by hand:\n  \"instructions\": [\"$persona_ref\"],"
    fi
    log "Persona hook added to $config_file"
  fi
  # Ship update.sh next to the payload source so updates can be run from anywhere.
  if [[ -f "$SCRIPT_DIR/update.sh" ]]; then
    cp "$SCRIPT_DIR/update.sh" "$INSTALL_ROOT/update.sh"
    chmod 0755 "$INSTALL_ROOT/update.sh"
    log "Update script installed at $INSTALL_ROOT/update.sh"
  fi

  log "Persona library at $telegram_root/personas ($seeded starter(s) added, existing kept)"
  log "Persona hook: config.instructions -> $persona_ref"
}

install_social_agent() {
  local telegram_root="$CILOT_CONFIG_DIR/opencode"
  local src="$PAYLOAD_DIR/postiz-agent"
  local skills_root="$telegram_root/skills"
  [[ -d "$src" ]] || return 0
  mkdir -p "$telegram_root/agents" "$skills_root/social-guidance"
  cp "$src/AGENTS.md" "$telegram_root/AGENTS.md"
  # The single restricted social-media agent. Its deny-by-default permission list is
  # enforced by OpenCode, so a standard account cannot reach a shell or a directory outside
  # its workspace even if the prompt is ignored.
  cp "$src/agents/social-media.md" "$telegram_root/agents/social-media.md"
  # The per-provider agent from an earlier layout is superseded by the shared agent.
  rm -f "$telegram_root/agents/postiz-social.md"
  cp "$src/skills/social-guidance/SKILL.md" "$skills_root/social-guidance/SKILL.md"
  # Provider skills are installed only for configured providers. The agent's permission
  # rules still admit each skill ID, so enabling a provider later is a config change plus a
  # re-run of the installer rather than an agent edit.
  if [[ -n "${POSTIZ_MCP_TOKEN:-}" && -n "${POSTIZ_MCP_URL:-}" ]]; then
    mkdir -p "$skills_root/postiz-guidance"
    cp "$src/skills/postiz-guidance/SKILL.md" "$skills_root/postiz-guidance/SKILL.md"
    chmod 644 "$skills_root/postiz-guidance/SKILL.md"
  else
    rm -rf "$skills_root/postiz-guidance"
  fi
  if [[ -n "${POSTFLARE_MCP_TOKEN:-}" && -n "${POSTFLARE_MCP_URL:-}" ]]; then
    mkdir -p "$skills_root/postflare-guidance"
    cp "$src/skills/postflare-guidance/SKILL.md" "$skills_root/postflare-guidance/SKILL.md"
    chmod 644 "$skills_root/postflare-guidance/SKILL.md"
  else
    rm -rf "$skills_root/postflare-guidance"
  fi
  # An earlier version installed these two as `tools/*.ts`, which 1.x loaded from disk.
  # The 2.x server cannot, and the bot's MCP server provides them instead, so leaving the
  # files behind would only mislead the next reader of the config directory.
  rm -f "$telegram_root/tools/postiz_upload_image.ts" "$telegram_root/tools/postiz_check_post.ts"
  rmdir "$telegram_root/tools" 2>/dev/null || true
  chmod 644 "$telegram_root/AGENTS.md" "$telegram_root/agents/social-media.md" \
    "$skills_root/social-guidance/SKILL.md"
}

install_image_plugin() {
  local plugin_dir="$OPENCODE_MAIN_CONFIG_DIR/plugins/cloudflare-image"
  local skill_dir="$OPENCODE_MAIN_CONFIG_DIR/skills/cf-image-guidance"
  local telegram_skill_dir="$CILOT_CONFIG_DIR/opencode/skills/cf-image-guidance"
  mkdir -p "$plugin_dir" "$skill_dir" "$telegram_skill_dir" "$OPENCODE_MAIN_CONFIG_DIR"
  cp "$PAYLOAD_DIR/opencode-image-plugin/v2-plugin.js" "$plugin_dir/index.js"
  cp "$PAYLOAD_DIR/opencode-image-plugin/SKILL.md" "$skill_dir/SKILL.md"
  # Same skill, but it names the tool the Telegram server exposes: an MCP server named
  # `telegram` turns `image_generate` into `telegram_image_generate`.
  cp "$PAYLOAD_DIR/opencode-image-plugin/SKILL.telegram.md" "$telegram_skill_dir/SKILL.md"
  chmod 644 "$plugin_dir/index.js" "$skill_dir/SKILL.md" "$telegram_skill_dir/SKILL.md"
  rm -f "$CILOT_CONFIG_DIR/opencode/tools/image_generate.ts"
  install_social_agent
  install_personas
  mkdir -p "$OPENCODE_MAIN_CONFIG_DIR" "$CILOT_CONFIG_DIR/opencode"
  if [[ ! -f "$OPENCODE_MAIN_CONFIG_DIR/package.json" ]]; then
    printf '%s\n' '{"private":true,"type":"module"}' >"$OPENCODE_MAIN_CONFIG_DIR/package.json"
    # We created this file, so uninstall may remove the dependency tree that goes with it.
    mkdir -p "$INSTALL_ROOT"
    : >"$OPENCODE_MAIN_PACKAGE_MARKER"
  fi
  if [[ ! -f "$CILOT_CONFIG_DIR/opencode/package.json" ]]; then
    printf '%s\n' '{"private":true,"type":"module"}' >"$CILOT_CONFIG_DIR/opencode/package.json"
  fi
  # Match the plugin package to the CLI that will load it. If that release has no npm
  # package (an unreleased local build, for example), fall back to the installer's pin
  # rather than failing the whole install.
  npm install --prefix "$OPENCODE_MAIN_CONFIG_DIR" --no-audit --no-fund --save-exact \
    "@opencode/plugin@$OPENCODE_MAIN_INSTALLED_VERSION" >/dev/null 2>&1 \
    || npm install --prefix "$OPENCODE_MAIN_CONFIG_DIR" --no-audit --no-fund --save-exact \
      "@opencode/plugin@$OPENCODE_MAIN_VERSION" >/dev/null
  if [[ ! -f "$OPENCODE_MAIN_CONFIG_DIR/opencode.jsonc" && ! -f "$OPENCODE_MAIN_CONFIG_DIR/opencode.json" ]]; then
    cat >"$OPENCODE_MAIN_CONFIG_DIR/opencode.jsonc" <<'EOF'
{
  "$schema": "https://opencode.ai/config.json"
}
EOF
  fi
  if [[ ! -f "$CILOT_CONFIG_DIR/opencode/opencode.jsonc" && ! -f "$CILOT_CONFIG_DIR/opencode/opencode.json" ]]; then
    cat >"$CILOT_CONFIG_DIR/opencode/opencode.jsonc" <<'EOF'
{
  "$schema": "https://opencode.ai/config.json"
}
EOF
  fi
  register_telegram_mcp
  # Add each configured provider MCP server independently, without overwriting unrelated
  # config. A provider is installed only when both its URL and token are present.
  if [[ -n "${POSTIZ_MCP_TOKEN:-}" && -n "${POSTIZ_MCP_URL:-}" ]]; then
    local postiz_url="${POSTIZ_MCP_URL:-}"
    # Use the OpenCode CLI so existing JSONC settings and MCP entries are preserved.
    HOME="$HOME" OPENCODE_CONFIG_DIR="$OPENCODE_MAIN_CONFIG_DIR" "$OPENCODE_MAIN_BIN_DIR/opencode" mcp add postiz --url "$postiz_url" --header 'Authorization=Bearer {env:POSTIZ_MCP_TOKEN}' --global >/dev/null
    HOME="$HOME" XDG_CONFIG_HOME="$CILOT_CONFIG_DIR" OPENCODE_CONFIG_DIR="$CILOT_CONFIG_DIR/opencode" "$CILOT_BIN_DIR/opencode" mcp add postiz --url "$postiz_url" --header 'Authorization=Bearer {env:POSTIZ_MCP_TOKEN}' --global >/dev/null
  fi
  if [[ -n "${POSTFLARE_MCP_TOKEN:-}" && -n "${POSTFLARE_MCP_URL:-}" ]]; then
    local postflare_url="${POSTFLARE_MCP_URL:-}"
    HOME="$HOME" OPENCODE_CONFIG_DIR="$OPENCODE_MAIN_CONFIG_DIR" "$OPENCODE_MAIN_BIN_DIR/opencode" mcp add postflare --url "$postflare_url" --header 'Authorization=Bearer {env:POSTFLARE_MCP_TOKEN}' --global >/dev/null
    HOME="$HOME" XDG_CONFIG_HOME="$CILOT_CONFIG_DIR" OPENCODE_CONFIG_DIR="$CILOT_CONFIG_DIR/opencode" "$CILOT_BIN_DIR/opencode" mcp add postflare --url "$postflare_url" --header 'Authorization=Bearer {env:POSTFLARE_MCP_TOKEN}' --global >/dev/null
  fi
  if [[ -n "${POSTIZ_MCP_TOKEN:-}" || -n "${POSTFLARE_MCP_TOKEN:-}" ]]; then
    redact_mcp_token_in_configs
  fi
}

# The three tools that 1.x loaded from `opencode/tools/*.ts`.
#
# A 2.x server has no tools directory, so the bot serves them from its own stdio MCP
# server. `codemode: false` is load-bearing: with the default, OpenCode only exposes the
# tools inside a `tools.telegram.*` sandbox and a direct call fails, which would leave the
# agent with no image generator at all.
register_telegram_mcp() {
  local node_bin
  node_bin="$(command -v node)"
  local image_dir="${OPENCODE_IMAGE_DIR:-$CILOT_DATA_DIR/opencode-generated-images}"
  local telegram_config="$CILOT_CONFIG_DIR/opencode/opencode.jsonc"
  [[ -f "$telegram_config" ]] || telegram_config="$CILOT_CONFIG_DIR/opencode/opencode.json"
  [[ -f "$node_bin" && -f "$BOT_SOURCE_DIR/dist/mcp/server.js" ]] \
    || die "The bot's MCP server was not built: $BOT_SOURCE_DIR/dist/mcp/server.js"

  HOME="$HOME" XDG_CONFIG_HOME="$CILOT_CONFIG_DIR" \
    OPENCODE_CONFIG_DIR="$CILOT_CONFIG_DIR/opencode" \
    "$CILOT_BIN_DIR/opencode" mcp add telegram --global \
    --env "SECRETS_FILE=$CILOT_CONFIG_DIR/secrets.json" \
    --env "OPENCODE_IMAGE_DIR=$image_dir" \
    -- "$node_bin" "$BOT_SOURCE_DIR/dist/mcp/server.js" >/dev/null \
    || die "Could not add the telegram MCP server to $telegram_config"

  # `mcp add` has no flag for this key, and without it the tools are unreachable.
  "$node_bin" - "$telegram_config" <<'NODE' || die "Could not disable codemode for the telegram MCP server"
const fs = require("node:fs");
const file = process.argv[2];
const config = JSON.parse(fs.readFileSync(file, "utf8"));
const server = config && config.mcp && config.mcp.servers && config.mcp.servers.telegram;
if (!server) {
  console.error(`No mcp.servers.telegram entry in ${file}`);
  process.exit(1);
}
server.codemode = false;
fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
NODE
  chmod 600 "$telegram_config"
  log "Telegram tools registered as MCP server 'telegram' in $telegram_config"
}

# Replace a Postiz token written literally into an OpenCode config with the environment
# reference.
#
# `mcp add` above writes the reference, so this only fires on a config that was edited by
# hand, restored from a backup, or produced by a much older install. It matters because those
# files get committed, pasted into issues, and copied between machines, and a credential in
# one of them is a credential in all of them. The token is read from the mode-600 env file and
# never printed, and the file is tightened to 600 whether or not it had to change.

# ---------------------------------------------------------------- add-ons

# Validates one add-on manifest against the Cilot version it will run under.
#
# Prints nothing and exits 0 when the manifest is usable; prints the reason and exits
# non-zero otherwise. The installer treats a failure as "leave this add-on disabled", and
# --check reports it without changing anything, so both callers share one rule set.
validate_addon_manifest() {
  local root="$1" bot_version="$2"
  node - "$root" "$bot_version" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");

const root = process.argv[2];
const botVersion = process.argv[3];
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(path.join(root, "addon.json"), "utf8"));
} catch (error) {
  fail(`addon.json is not readable: ${error.message}`);
}
if (!/^[a-z][a-z0-9_]{1,23}$/.test(manifest.id)) fail(`invalid id: ${manifest.id}`);
if (manifest.scope !== "global" && manifest.scope !== "per-user") fail("scope must be global or per-user");
if (typeof manifest.entry !== "string" || !manifest.entry) fail("entry is missing");
if (path.isAbsolute(manifest.entry) || manifest.entry.split(/[\\/]/).includes("..")) {
  fail("entry escapes the add-on directory");
}
if (!fs.existsSync(path.join(root, manifest.entry))) fail(`entry is missing: ${manifest.entry}`);
if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+/.test(manifest.version)) {
  fail("version is not semver");
}
const parse = (value) => {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(value));
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
};
if (manifest.minCilotVersion) {
  const current = parse(botVersion);
  const minimum = parse(manifest.minCilotVersion);
  if (current && minimum) {
    for (let index = 0; index < 3; index += 1) {
      if (current[index] > minimum[index]) break;
      if (current[index] < minimum[index]) {
        fail(`requires Cilot ${manifest.minCilotVersion}, this is ${botVersion}`);
      }
    }
  }
}
NODE
}


# Copy and install the bundled add-ons.
#
# The code lives under $INSTALL_ROOT/addons, config under $CILOT_CONFIG_DIR/addons and
# state under the XDG state directory; only the first is deployment output. Config is
# seeded once and never touched again, because re-running the installer must not reset a
# profile or a grant the admin has since changed.
install_addons() {
  local payload_addons="$PAYLOAD_DIR/addons"
  if [[ ! -d "$payload_addons" ]]; then
    log "No add-ons are bundled with this installer"
    return 0
  fi

  local addon_root="$INSTALL_ROOT/addons"
  local config_root="$CILOT_CONFIG_DIR/addons"
  local state_root="${XDG_STATE_HOME:-$HOME/.local/state}/cilot/addons"
  local bot_version
  bot_version="$(node -p "require('$BOT_SOURCE_DIR/package.json').version" 2>/dev/null || true)"
  [[ -n "$bot_version" ]] || bot_version="0.0.0"

  mkdir -p "$addon_root" "$config_root" "$state_root"
  chmod 700 "$config_root" "$state_root"

  local src id target log_file
  for src in "$payload_addons"/*; do
    [[ -d "$src" ]] || continue
    id="$(basename "$src")"
    if ! [[ "$id" =~ ^[a-z][a-z0-9_]{1,23}$ ]]; then
      log "Skipping add-on with an invalid id: $id"
      continue
    fi

    target="$addon_root/$id"
    # Code is disposable; only config and state must survive a re-install.
    rm -rf "$target"
    mkdir -p "$target"
    tar -C "$src" --exclude=node_modules --exclude='*.log' -cf - . | tar -C "$target" -xf -

    log_file="$addon_root/$id-install.log"
    if [[ -f "$target/package-lock.json" ]]; then
      if ! (cd "$target" && npm ci --omit=dev --no-audit --no-fund) >"$log_file" 2>&1; then
        log "Add-on $id: dependency install failed; the add-on stays disabled. Log: $log_file"
        continue
      fi
    fi

    # The built output is committed, so a normal install needs no TypeScript toolchain.
    # Building here is the fallback for a checkout where dist/ was not shipped.
    if [[ ! -f "$target/dist/server.js" ]]; then
      if ! (cd "$target" && npm install --no-audit --no-fund && npm run build) >>"$log_file" 2>&1; then
        log "Add-on $id: build failed; the add-on stays disabled. Log: $log_file"
        continue
      fi
    fi

    local reason
    if ! reason="$(validate_addon_manifest "$target" "$bot_version" 2>&1)"; then
      log "Add-on $id: manifest validation failed (${reason:-unknown}); the add-on stays disabled"
      continue
    fi

    rm -f "$log_file"
    seed_addon_config "$id" "$target"
    log "Add-on installed: $id ($target)"
  done
}

seed_addon_config() {
  local id="$1"
  local root="$2"
  local dir="$CILOT_CONFIG_DIR/addons/$id"

  if [[ -d "$dir" ]]; then
    log "Add-on config exists, keeping it: $id"
    return 0
  fi

  mkdir -p "$dir"
  chmod 700 "$dir"
  cat >"$dir/policy.json" <<'EOF'
{
  "version": 1,
  "default": "admin-only",
  "users": {}
}
EOF
  chmod 600 "$dir/policy.json"

  # A `global` add-on has one profile at the config root, so its defaults are seeded now.
  # A `per-user` profile is created when the admin grants an account.
  node - "$root/addon.json" "$root/default-config.json" "$dir" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");

const [manifestFile, defaultsFile, configRoot] = process.argv.slice(2);
const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
if (manifest.scope !== "global") process.exit(0);

const target = path.join(configRoot, "config.json");
if (fs.existsSync(target)) process.exit(0);

let defaults = {};
try {
  defaults = JSON.parse(fs.readFileSync(defaultsFile, "utf8"));
} catch {
  defaults = {};
}
fs.writeFileSync(target, `${JSON.stringify(defaults, null, 2)}\n`, { mode: 0o600 });
NODE
}

# Register the add-ons named by --enable-addon.
#
# This mirrors what `/addons` does: one MCP entry, the `"<id>_*"` permission in the standard
# agents, and a `use` grant for the admin whose Telegram id is configured. It is a
# convenience for a scripted install, not the normal path.
register_enabled_addons() {
  [[ ${#ENABLE_ADDONS[@]} -gt 0 ]] || return 0

  local id admin_id state_root config_file agents_dir user_root node_bin
  state_root="${XDG_STATE_HOME:-$HOME/.local/state}/cilot/addons"
  config_file="$CILOT_CONFIG_DIR/opencode/opencode.jsonc"
  [[ -f "$config_file" ]] || config_file="$CILOT_CONFIG_DIR/opencode/opencode.json"
  agents_dir="$CILOT_CONFIG_DIR/opencode/agents"
  user_root="${CILOT_USER_ROOT:-$HOME/.local/share/tg-workspaces/users}"
  node_bin="$(command -v node)"
  admin_id="$(printf '%s' "${TELEGRAM_ADMIN_USER_IDS:-}" | cut -d, -f1 | tr -d ' ')"
  [[ -n "$admin_id" ]] || admin_id="${TELEGRAM_ALLOWED_USER_ID:-}"

  for id in "${ENABLE_ADDONS[@]}"; do
    if ! [[ "$id" =~ ^[a-z][a-z0-9_]{1,23}$ ]]; then
      log "Skipping --enable-addon with an invalid id: $id"
      continue
    fi
    local root="$INSTALL_ROOT/addons/$id"
    if [[ ! -f "$root/addon.json" ]]; then
      log "--enable-addon $id: not installed"
      continue
    fi

    if node - "$id" "$root" "$CILOT_CONFIG_DIR/addons/$id" "$state_root/$id" \
      "$config_file" "$agents_dir" "$user_root" "$node_bin" "$admin_id" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");

const [
  id,
  root,
  configRoot,
  stateRoot,
  configFile,
  agentsDir,
  userRoot,
  nodeBin,
  adminId,
] = process.argv.slice(2);
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const manifest = JSON.parse(fs.readFileSync(path.join(root, "addon.json"), "utf8"));

let document;
try {
  document = JSON.parse(fs.readFileSync(configFile, "utf8"));
} catch (error) {
  fail(`${configFile} is not plain JSON: ${error.message}`);
}
document.mcp = document.mcp && typeof document.mcp === "object" ? document.mcp : {};
document.mcp.servers = document.mcp.servers && typeof document.mcp.servers === "object" ? document.mcp.servers : {};
document.mcp.servers[id] = {
  type: "local",
  command: [nodeBin, path.join(root, manifest.entry)],
  environment: {
    CILOT_ADDON_ID: id,
    CILOT_ADDON_CONFIG_ROOT: configRoot,
    CILOT_ADDON_STATE_ROOT: stateRoot,
    CILOT_USER_ROOT: userRoot,
  },
  codemode: false,
};
fs.writeFileSync(configFile, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });

if (manifest.scope === "per-user" && /^\d+$/.test(adminId)) {
  const policyFile = path.join(configRoot, "policy.json");
  let policy = { version: 1, default: "admin-only", users: {} };
  try {
    policy = JSON.parse(fs.readFileSync(policyFile, "utf8"));
  } catch {
    // The seed above is already the same shape.
  }
  if (!policy.users || typeof policy.users !== "object") policy.users = {};
  policy.users[adminId] = { grant: "use", updatedAt: new Date().toISOString() };
  fs.writeFileSync(policyFile, `${JSON.stringify(policy, null, 2)}\n`, { mode: 0o600 });

  const profileDir = path.join(configRoot, "users", adminId);
  const profileFile = path.join(profileDir, "config.json");
  if (!fs.existsSync(profileFile)) {
    fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    let defaults = {};
    try {
      defaults = JSON.parse(fs.readFileSync(path.join(root, "default-config.json"), "utf8"));
    } catch {
      defaults = {};
    }
    fs.writeFileSync(profileFile, `${JSON.stringify(defaults, null, 2)}\n`, { mode: 0o600 });
  }
}

let agentFiles = [];
try {
  agentFiles = fs.readdirSync(agentsDir).filter((name) => name.endsWith(".md"));
} catch {
  agentFiles = [];
}
for (const name of agentFiles) {
  const file = path.join(agentsDir, name);
  const lines = fs.readFileSync(file, "utf8").split("\n");
  const key = `"${id}_*": allow`;
  if (lines.some((line) => line.trim() === key)) continue;

  // V2 agents use an ordered `permissions:` array of {action, resource, effect}.
  const v2Start = lines.findIndex((line) => /^permissions:\s*$/.test(line));
  if (v2Start >= 0) {
    if (lines.some((line) => line.trim() === `- action: "${id}_*"`)) continue;
    let insertAt = v2Start + 1;
    while (insertAt < lines.length) {
      const line = lines[insertAt];
      if (line.startsWith("---") || (line.length > 0 && !line.startsWith(" ") && !line.startsWith("#"))) {
        break;
      }
      insertAt += 1;
    }
    lines.splice(
      insertAt,
      0,
      `  - action: "${id}_*"`,
      `    resource: "*"`,
      `    effect: allow`,
    );
    fs.writeFileSync(file, lines.join("\n"));
    continue;
  }

  // V1 agents use a `permission:` map with last match winning.
  const start = lines.findIndex((line) => /^permission:\s*$/.test(line));
  if (start < 0) continue;
  let insertAt = start + 1;
  while (insertAt < lines.length) {
    const line = lines[insertAt];
    if (line.startsWith("---") || (line.length > 0 && !line.startsWith(" ") && !line.startsWith("#"))) {
      break;
    }
    insertAt += 1;
  }
  lines.splice(insertAt, 0, `  ${key}`);
  fs.writeFileSync(file, lines.join("\n"));
}
NODE
    then
      log "Add-on enabled at install: $id"
    else
      log "--enable-addon $id: registration failed"
    fi
  done
}

redact_mcp_token_in_configs() {
  local provider envvar envfile token="" config
  # Read the value out of the env file. Never echoed: this is a credential, and a log line
  # or a shell trace would be a copy of it somewhere it does not belong.
  for provider in postiz postflare; do
    if [[ "$provider" == "postiz" ]]; then
      envvar="POSTIZ_MCP_TOKEN"
      envfile="$INSTALL_ROOT/opencode-postiz.env"
    else
      envvar="POSTFLARE_MCP_TOKEN"
      envfile="$INSTALL_ROOT/opencode-postflare.env"
    fi
    token=""
    if [[ -f "$envfile" ]]; then
      token="$(sed -n "s/^${envvar}=//p" "$envfile" | head -n 1)"
    fi
    if [[ -z "$token" ]]; then
      if [[ "$envvar" == "POSTIZ_MCP_TOKEN" ]]; then
        token="${POSTIZ_MCP_TOKEN:-}"
      else
        token="${POSTFLARE_MCP_TOKEN:-}"
      fi
    fi
    if [[ -z "$token" ]]; then
      continue
    fi

    for config in "$OPENCODE_MAIN_CONFIG_DIR/opencode.jsonc" \
      "$CILOT_CONFIG_DIR/opencode/opencode.jsonc"; do
      [[ -f "$config" ]] || continue
      if grep -qF "$token" "$config" 2>/dev/null; then
        # Matched by the token value itself, so nothing else in the file is touched.
        sed -i "s|Bearer $token|Bearer {env:${envvar}}|g; s|\"Authorization\": \"$token\"|\"Authorization\": \"Bearer {env:${envvar}}\"|g" "$config"
        log "Redacted a plaintext ${provider} token in $config"
      fi
      chmod 600 "$config"
    done
  done
}

write_systemd_units() {
  mkdir -p "$USER_SYSTEMD_DIR"
  # opencode.service is the one unit that may predate Cilot. Keep a copy of anything we did
  # not write before taking it over, so a custom ExecStart or environment is recoverable.
  # A unit from an older installer has no marker but does point at our environment file, and
  # that one is safe to replace in place.
  if [[ -f "$USER_SYSTEMD_DIR/opencode.service" ]] \
    && ! grep -q '^# Managed by the Cilot installer$' "$USER_SYSTEMD_DIR/opencode.service" \
    && ! grep -qF "EnvironmentFile=$INSTALL_ROOT/opencode-main.env" "$USER_SYSTEMD_DIR/opencode.service"; then
    cp -p "$USER_SYSTEMD_DIR/opencode.service" "$USER_SYSTEMD_DIR/opencode.service.before-cilot"
    log "Existing opencode.service saved as $USER_SYSTEMD_DIR/opencode.service.before-cilot"
  fi
  cat >"$USER_SYSTEMD_DIR/opencode.service" <<EOF
# Managed by the Cilot installer
[Unit]
Description=OpenCode V2 server
After=network-online.target
Wants=network-online.target

[Service]
Environment=HOME=$HOME
Environment=OPENCODE_CONFIG_DIR=$OPENCODE_MAIN_CONFIG_DIR
EnvironmentFile=$INSTALL_ROOT/opencode-main.env
EnvironmentFile=$INSTALL_ROOT/opencode-cloudflare.env
EnvironmentFile=$INSTALL_ROOT/opencode-postiz.env
EnvironmentFile=$INSTALL_ROOT/opencode-postflare.env
ExecStart=$OPENCODE_MAIN_BIN_DIR/opencode serve --hostname=127.0.0.1 --port=5100
Restart=always
RestartSec=3
UMask=0077

[Install]
WantedBy=default.target
EOF
  cat >"$USER_SYSTEMD_DIR/cilot-server.service" <<EOF
[Unit]
Description=Cilot OpenCode server
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$HOME
Environment=HOME=$HOME
Environment=OPENCODE_CONFIG_DIR=$CILOT_CONFIG_DIR/opencode
Environment=XDG_CONFIG_HOME=$CILOT_CONFIG_DIR
Environment=XDG_DATA_HOME=$CILOT_DATA_DIR
Environment=XDG_STATE_HOME=$CILOT_STATE_DIR
Environment=XDG_CACHE_HOME=$CILOT_CACHE_DIR
EnvironmentFile=$INSTALL_ROOT/server.env
# Custom env secrets from the bot's /vault menu. The file appears after the first secret
# is added, and the bot restarts this unit itself when that happens.
EnvironmentFile=-$CILOT_CONFIG_DIR/secrets.env
EnvironmentFile=$INSTALL_ROOT/opencode-cloudflare.env
EnvironmentFile=$INSTALL_ROOT/opencode-postiz.env
EnvironmentFile=$INSTALL_ROOT/opencode-postflare.env
ExecStart=$CILOT_BIN_DIR/opencode serve --hostname=127.0.0.1 --port=4096
Restart=always
RestartSec=3
TimeoutStopSec=20
UMask=0077

[Install]
WantedBy=default.target
EOF
  cat >"$USER_SYSTEMD_DIR/cilot-bot.service" <<EOF
[Unit]
Description=Cilot Telegram Agent
Wants=network-online.target cilot-server.service
After=network-online.target cilot-server.service

[Service]
Type=simple
WorkingDirectory=$BOT_SOURCE_DIR
Environment=HOME=$HOME
Environment=OPENCODE_CONFIG_DIR=$CILOT_CONFIG_DIR/opencode
Environment=XDG_CONFIG_HOME=$HOME/.config
Environment=PATH=$CILOT_BIN_DIR:/usr/local/bin:/usr/bin:/bin
Environment=NODE_ENV=production
EnvironmentFile=$BOT_SOURCE_DIR/.env
EnvironmentFile=$INSTALL_ROOT/server.env
ExecStart=$(command -v node) $BOT_SOURCE_DIR/dist/cli.js start --mode sources
Restart=always
RestartSec=5
TimeoutStopSec=20
UMask=0077

[Install]
WantedBy=default.target
EOF
  chmod 644 "$USER_SYSTEMD_DIR/opencode.service" "$USER_SYSTEMD_DIR/cilot-server.service" "$USER_SYSTEMD_DIR/cilot-bot.service"
}

start_services() {
  systemctl --user daemon-reload
  systemctl --user enable opencode.service cilot-server.service cilot-bot.service
  systemctl --user restart opencode.service cilot-server.service cilot-bot.service
  sleep 3
  systemctl --user is-active --quiet opencode.service || die "opencode.service did not start."
  systemctl --user is-active --quiet cilot-server.service || die "cilot-server.service did not start."
  systemctl --user is-active --quiet cilot-bot.service || die "cilot-bot.service did not start."
}

main() {
  if [[ "${1:-}" == "--check" || "${1:-}" == "--preflight" ]]; then
    ensure_bootstrap_tools
    preflight_check
    exit 0
  fi

  refuse_root
  ensure_bootstrap_tools
  # Settings first, then the expensive steps. On a machine with no settings file this asks for
  # the two required values when a terminal is present, writes the template, and stops at the
  # first missing value, so the operator gets one concrete path to edit instead of a failure
  # that leaves ~/.config/cilot absent. It also keeps a bad id or an empty token from being
  # discovered after Node has been downloaded and packages installed.
  print_setup_contract
  collect_required_settings
  resolve_primary_ids
  write_settings_file
  persist_asked_settings
  validate_placeholders
  install_nodejs
  require_command npm
  ensure_build_toolchain
  check_platform
  install_main_opencode
  install_opencode_binary "$CILOT_VERSION" "$CILOT_BIN_DIR/opencode"
  copy_payload
  install_addons
  write_runtime_files
  install_image_plugin
  register_enabled_addons
  write_systemd_units
  start_services
  if [[ -z "${CF_WORKERS_AI_ACCOUNT:-}" || -z "${CF_WORKERS_AI_TOKEN:-}" ]]; then
    log "Images are not configured; add CF_WORKERS_AI_ACCOUNT/TOKEN later or use /vault."
  fi
  log "Installed OpenCode, the Cilot agent, the Cloudflare image tool, and user services."
  log "Main OpenCode: $OPENCODE_MAIN_URL"
  log "Cilot OpenCode: $CILOT_URL"
  if [[ -n "$INSTALL_ENV_FILE" ]]; then
    log "Settings kept in $INSTALL_ENV_FILE; re-run ./install.sh after a git pull to apply changes."
  else
    log "Settings written to $DEFAULT_ENV_FILE; edit that file, not install.sh."
  fi
}

main "$@"
