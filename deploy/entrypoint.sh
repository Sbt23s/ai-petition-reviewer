#!/bin/sh
# =============================================================================
# Application 3 — citizen-petition-ai-poc — backend entrypoint
#
# Boot order:
#   1. make sure the data directory exists inside the volume
#   2. fail fast on a missing JWT_SECRET, with a readable message
#   3. seed the database — ONCE, guarded by a marker (see below)
#   4. force DEMO_MODE to false — on EVERY start, fatal if it fails
#   5. exec the API
#
# POSIX sh only. The image is Debian slim, where /bin/sh is dash, and this file
# is bind-mounted rather than baked in, so it must not assume bash.
#
# -----------------------------------------------------------------------------
# WHY THE SEED IS GUARDED RATHER THAN RUN EVERY TIME
#
# server/src/db/seed-tn.ts is idempotent in structure — roles, permissions,
# users, prompts and the knowledge base all use INSERT OR IGNORE, and DEMO_MODE
# is INSERT OR IGNORE too, so an operator who sets it to 'false' keeps that.
#
# It is NOT idempotent in one respect. This runs unconditionally, outside any
# guard:
#
#     UPDATE app_user SET password_hash = ?, password_salt = ? WHERE username = ?
#
# for citizen1 and gro. The intent upstream is "repair an account whose password
# has drifted", but on a production restart it means: every password an operator
# changed is silently reset to the published defaults, Citizen@123 and
# Officer@123. A container restart would quietly undo a security control.
#
# So the seed runs when the marker is absent, and the marker lives in the
# persistent volume. The script is still invoked on every start — it just
# decides correctly. That is what makes it safe to leave in the boot path.
#
# Seeding is also mandatory on first boot, not optional: initSchema() creates
# the gro user and the GRIEVANCE_OFFICER role but grants that role NO
# permissions. Without the seed the officer authenticates and then gets 403 from
# every route, which looks like a broken deployment rather than a missing step.
#
# SEED_ON_START:
#   auto    (default)  seed only when the marker is absent
#   always             seed on every start — RESETS BOTH PASSWORDS, see above
#   never              never seed; for a database restored from backup
# =============================================================================

set -eu

log() { printf '[entrypoint] %s\n' "$*"; }
die() { printf '[entrypoint] FATAL: %s\n' "$*" >&2; exit 1; }

# -----------------------------------------------------------------------------
# redact — mask the demo credentials the seed prints to stdout.
#
# seed-tn.js ends by logging its two logins in the clear:
#
#     citizen1 / Citizen@123   Citizen
#     gro      / Officer@123   Government Grievance Officer
#
# That is application output, not ours, but this script is what runs it, so the
# passwords would land in the container's json-file log — 30 MB of retained
# history per the compose logging block. Everything else the seed prints passes
# through untouched.
#
# Falls back to cat where sed is unavailable, so a thin base image cannot turn a
# cosmetic step into a boot failure.
# -----------------------------------------------------------------------------
if command -v sed >/dev/null 2>&1; then
    redact() { sed -E 's#(citizen1|gro)([[:space:]]*/[[:space:]]*)[^[:space:]]+#\1\2********#g'; }
else
    redact() { cat; }
fi

# -----------------------------------------------------------------------------
# harden_demo_mode — force system_config.DEMO_MODE to 'false'.
#
# WHY. GET /api/auth/demo-users carries no authenticate middleware and is
# reachable by anyone who can reach the API. When system_config.DEMO_MODE is
# 'true' it returns usernames and plaintext passwords that work. The seed writes
# exactly that value:
#
#     INSERT OR IGNORE INTO system_config (key, value, description)
#     VALUES ('DEMO_MODE', 'true', ...)
#
# so a correct first boot comes up with the endpoint ENABLED. This closes it.
#
# It is a deployment control, NOT a fix. The route still exists and still
# answers; it just refuses to serve the list. Removing the route is an
# application change and is out of scope for this script.
#
# WRITTEN ON EVERY START, not only after seeding. The seed uses INSERT OR
# IGNORE, so a later re-seed cannot revert it — but a volume restored from an
# older backup, or a manual edit, could. Re-asserting costs one UPSERT.
#
# Backend selection follows the rule "sqlite3 only if it is already there". The
# runtime image installs no sqlite3 CLI, so in practice this takes the node
# branch and uses better-sqlite3, which is already a production dependency of
# the server workspace. Nothing is installed either way.
#
# Prints only the key name and its new value. No password, no secret, no
# connection string.
# -----------------------------------------------------------------------------
harden_demo_mode() {
    _hdm_db="$1"
    _hdm_desc="Demo credentials endpoint disabled by App 3 deployment hardening"

    if command -v sqlite3 >/dev/null 2>&1; then
        _hdm_via="sqlite3 CLI"
        sqlite3 "$_hdm_db" "
PRAGMA busy_timeout = 5000;
INSERT INTO system_config (key, value, description)
VALUES ('DEMO_MODE', 'false', '$_hdm_desc')
ON CONFLICT(key) DO UPDATE SET value = 'false', updated_at = datetime('now');
" >/dev/null 2>&1 || return 1
        _hdm_val="$(sqlite3 "$_hdm_db" "SELECT value FROM system_config WHERE key = 'DEMO_MODE';" 2>/dev/null)" || return 1
    else
        _hdm_via="node + better-sqlite3"
        # --input-type=commonjs is explicit because /app/server/package.json
        # declares "type": "module"; without it the require() below is at the
        # mercy of how this Node version types an --eval string.
        #
        # fileMustExist stops a typo in DB_PATH silently creating an empty
        # database that then looks successfully hardened.
        #
        # Every SQL value is bound, never interpolated — which also keeps this
        # program free of the double quotes and dollar signs that the
        # surrounding shell string would otherwise mangle.
        _hdm_val="$(node --input-type=commonjs -e "
const Database = require('better-sqlite3');
const db = new Database(process.argv[1], { fileMustExist: true, timeout: 5000 });
const t = db.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?').get('table', 'system_config');
if (t === undefined) { console.error('system_config table is missing - this database was never initialised'); process.exit(3); }
db.prepare('INSERT INTO system_config (key, value, description) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime(?)').run('DEMO_MODE', 'false', process.argv[2], 'now');
const row = db.prepare('SELECT value FROM system_config WHERE key = ?').get('DEMO_MODE');
db.close();
console.log(row === undefined ? '' : String(row.value));
" "$_hdm_db" "$_hdm_desc")" || return 1
    fi

    # Read back and assert. A write that reported success but left the row
    # unchanged is exactly the failure this whole step exists to prevent.
    [ "$_hdm_val" = "false" ] || return 1

    log "hardening: DEMO_MODE = $_hdm_val  (via $_hdm_via)"
    return 0
}

APP_ROOT="${APP_ROOT:-/app}"
cd "$APP_ROOT" || die "application root $APP_ROOT is not reachable"

SERVER_MAIN="server/dist/index.js"
SEED_MAIN="server/dist/db/seed-tn.js"

# -----------------------------------------------------------------------------
# 1. data directory
#
# DB_PATH is set by compose to /app/server/data/gov.db. Deriving the directory
# from it rather than hard-coding keeps the marker beside the database if the
# path is ever moved.
# -----------------------------------------------------------------------------
DB_PATH="${DB_PATH:-$APP_ROOT/server/data/gov.db}"
DATA_DIR="$(dirname "$DB_PATH")"
SEED_MARKER="${SEED_MARKER:-$DATA_DIR/.seeded}"

mkdir -p "$DATA_DIR/uploads" 2>/dev/null || true

[ -d "$DATA_DIR" ] || die "data directory $DATA_DIR does not exist and could not be created"
[ -w "$DATA_DIR" ] || die "data directory $DATA_DIR is not writable by $(id -un). The named volume must be owned by uid $(id -u)."

log "application root : $APP_ROOT"
log "data directory   : $DATA_DIR"
log "database         : $DB_PATH"

# -----------------------------------------------------------------------------
# 2. required configuration
#
# The API throws on this by itself when NODE_ENV=production, but it does so from
# a module-level import as an unhandled exception. Checking here turns a stack
# trace into one actionable line. The seed imports the same module, so it would
# fail the same way.
#
# The value is never echoed.
# -----------------------------------------------------------------------------
if [ "${NODE_ENV:-}" = "production" ] && [ -z "${JWT_SECRET:-}" ]; then
    die "JWT_SECRET is unset. Generate one with: openssl rand -hex 32, then put it in deploy/.env"
fi

[ -f "$SERVER_MAIN" ] || die "$SERVER_MAIN is missing — the image did not build correctly"

# -----------------------------------------------------------------------------
# 3. seed
# -----------------------------------------------------------------------------
SEED_ON_START="${SEED_ON_START:-auto}"
should_seed=no

case "$SEED_ON_START" in
    never)
        log "seed: skipped (SEED_ON_START=never)"
        ;;
    always)
        log "seed: forced (SEED_ON_START=always)"
        log "seed: WARNING — this resets the citizen1 and gro passwords to their seed defaults"
        should_seed=yes
        ;;
    auto)
        if [ -f "$SEED_MARKER" ]; then
            log "seed: already applied on $(cat "$SEED_MARKER" 2>/dev/null | head -1), skipping"
            log "seed: to re-run deliberately, set SEED_ON_START=always or delete $SEED_MARKER"
        else
            log "seed: first boot for this volume — seeding"
            should_seed=yes
        fi
        ;;
    *)
        die "SEED_ON_START must be auto, always or never (got '$SEED_ON_START')"
        ;;
esac

if [ "$should_seed" = "yes" ]; then
    [ -f "$SEED_MAIN" ] || die "$SEED_MAIN is missing — the image did not build correctly"

    # The compiled seed. No tsx, no TypeScript, no devDependencies — this is why
    # the build stage compiles src/db/seed-tn.ts into dist and why the two .sql
    # files are copied next to it. seed-tn.js calls initSchema() itself, so a
    # first boot creates the whole schema here.
    # Output is captured rather than streamed so the credentials the seed prints
    # can be masked before they reach the container log. A pipe would have lost
    # the exit status: POSIX sh has no PIPESTATUS.
    _seed_log="${TMPDIR:-/tmp}/app3-seed.$$.log"
    if node "$SEED_MAIN" >"$_seed_log" 2>&1; then
        _seed_rc=0
    else
        _seed_rc=1
    fi
    redact < "$_seed_log"
    rm -f "$_seed_log"

    if [ "$_seed_rc" -eq 0 ]; then
        printf '%s  seeded by entrypoint.sh (SEED_ON_START=%s)\n' \
            "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$SEED_ON_START" > "$SEED_MARKER"
        log "seed: completed, marker written to $SEED_MARKER"
    else
        # A failure here is fatal by design. Starting anyway would produce an
        # API whose officer role holds no permissions, which presents as every
        # route returning 403 — far harder to diagnose than a refusal to boot.
        #
        # It also means the hardening step below is never reached on a failed
        # seed, which is the required ordering: DEMO_MODE is only touched once
        # the seed has actually succeeded.
        die "seed failed. The database is not usable; refusing to start the API."
    fi
fi

# -----------------------------------------------------------------------------
# 4. DEMO_MODE hardening
#
# Runs after a successful seed on first boot, and again on every later start so
# the setting cannot drift back. See harden_demo_mode() above for why.
# -----------------------------------------------------------------------------
if [ -f "$DB_PATH" ]; then
    if harden_demo_mode "$DB_PATH"; then
        :
    else
        die "could not set DEMO_MODE=false in $DB_PATH. Refusing to start the API, because /api/auth/demo-users would serve working credentials to unauthenticated callers."
    fi
else
    # Only reachable with SEED_ON_START=never on a volume that has no database.
    # Nothing to harden, and nothing exposed: the demo-users route reads
    # system_config and serves the list only when the value is exactly 'true',
    # so an absent row already means 404. index.js will create the schema, and
    # the next start will harden it.
    log "hardening: no database at $DB_PATH yet, nothing to write"
    log "hardening: DEMO_MODE is absent, which already leaves /api/auth/demo-users disabled"
fi

# -----------------------------------------------------------------------------
# 5. hand over
#
# exec, so node replaces this shell and receives SIGTERM directly instead of it
# being swallowed by a wrapper.
# -----------------------------------------------------------------------------
log "starting API on port ${PORT:-4000}"
exec node "$SERVER_MAIN"
