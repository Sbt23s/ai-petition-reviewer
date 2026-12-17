#!/bin/sh
# =============================================================================
# Application 3 — citizen-petition-ai-poc — RESTORE
#
# Restores gov.db and uploads/ from an archive produced by backup.sh.
#
# -----------------------------------------------------------------------------
# EVERYTHING HERE IS SCOPED TO APPLICATION 3.
#
#   compose project   citizen-petition-ai-poc     (always passed as -p)
#   services          api, web                    (named explicitly, one by one)
#   named volume      citizen_petition_data       (named explicitly)
#   image             citizen-petition-ai-poc-api:latest
#   paths             /app/server/data/{gov.db,uploads,.seeded}
#
# Service lifecycle uses `docker compose -p citizen-petition-ai-poc stop api web`
# and `... up -d api web` — both filtered by project AND by service name, so they
# cannot reach Application 1 (ai-petition-generator, :8000) or Application 2
# (post-design-generator, :8100/:8101).
#
# The volume surgery runs in ONE throwaway container started from App 3's own
# image with App 3's own volume attached, removed by --rm when it exits.
#
# NONE OF THESE APPEAR ANYWHERE IN THIS FILE:
#   docker compose down            (would remove networks other stacks may share)
#   docker stop $(docker ps -q)    (stops everything on the host)
#   docker system prune            (global)
#   docker volume prune            (global — would delete other apps' data)
#   docker image prune -af         (global)
#
# -----------------------------------------------------------------------------
# ORDER OF OPERATIONS — validate first, stop second
#
# Every check that can be made without an outage is made BEFORE anything is
# stopped. A corrupt or truncated archive is therefore rejected while App 3 is
# still serving traffic, and the restore becomes a no-op rather than an outage:
#
#   1. archive exists, is a readable tar.gz, contains gov.db
#   2. checksum verified against the .sha256 sidecar when present
#   3. extract to a host staging directory
#   4. SQLite magic header check on the staged gov.db
#   5. PRAGMA integrity_check + schema sanity, inside an App 3 container
#   --- only now is anything stopped ---
#   6. stop api and web
#   7. move the current contents aside into the volume (.pre-restore-<ts>)
#   8. copy in the restored database and uploads, remove stale WAL sidecars
#   9. fix ownership and permissions
#  10. re-verify in place
#  11. start api and web, wait for health
#
# If step 7 or later fails, the previous contents are put back from
# .pre-restore-<ts> and the services are started again. If even that fails, the
# script stops and prints the exact recovery command rather than guessing.
#
# -----------------------------------------------------------------------------
# WHY THE -wal AND -shm FILES ARE DELETED
#
# The database runs in WAL mode. gov.db-wal holds committed transactions that
# are not yet in gov.db. Dropping a restored gov.db next to the OLD gov.db-wal
# would leave SQLite trying to replay one database's write-ahead log onto
# another's pages — the single most reliable way to corrupt a restore.
#
# The archive's gov.db came from VACUUM INTO, which folds the WAL in, so a
# restored database is complete on its own and needs no sidecar. They are
# removed, not preserved.
#
# -----------------------------------------------------------------------------
# USAGE
#
#   ./restore.sh <archive.tar.gz> [--yes]
#
#   --yes   skip the interactive confirmation (required for non-interactive use)
# =============================================================================

set -eu

# --- App 3 identity. Nothing outside this block names a docker resource. -----
PROJECT="citizen-petition-ai-poc"
API_SERVICE="api"
WEB_SERVICE="web"
VOLUME="citizen_petition_data"
API_IMAGE="citizen-petition-ai-poc-api:latest"

DATA_DIR="/app/server/data"          # the volume mount point inside a container
HEALTH_URL="http://127.0.0.1:8201/api/health"

TS="$(date -u '+%Y%m%d-%H%M%S')"
PRE_RESTORE_DIR="$DATA_DIR/.pre-restore-$TS"

log()  { printf '[restore] %s\n' "$*"; }
warn() { printf '[restore] WARNING: %s\n' "$*" >&2; }
die()  { printf '[restore] FATAL: %s\n' "$*" >&2; exit 1; }

STAGE=""
SERVICES_STOPPED=no

cleanup() {
    [ -n "$STAGE" ] && [ -d "$STAGE" ] && rm -rf "$STAGE"
    return 0
}
trap cleanup EXIT INT TERM

# -----------------------------------------------------------------------------
# Arguments — an explicit archive path is REQUIRED. There is no default and no
# "latest" guess: restoring the wrong backup is as damaging as not restoring.
# -----------------------------------------------------------------------------
ARCHIVE=""
ASSUME_YES=no
for arg in "$@"; do
    case "$arg" in
        --yes|-y) ASSUME_YES=yes ;;
        -*)       die "unknown option: $arg" ;;
        *)        [ -z "$ARCHIVE" ] && ARCHIVE="$arg" || die "more than one archive given" ;;
    esac
done

[ -n "$ARCHIVE" ] || die "usage: $0 <archive.tar.gz> [--yes]"
[ -f "$ARCHIVE" ] || die "archive not found: $ARCHIVE"
[ -r "$ARCHIVE" ] || die "archive is not readable: $ARCHIVE"

command -v docker >/dev/null 2>&1 || die "docker is not on PATH"
docker compose version >/dev/null 2>&1 || die "docker compose (v2) is required"
docker image inspect "$API_IMAGE" >/dev/null 2>&1 \
    || die "image $API_IMAGE not found. Build it first: docker compose -p $PROJECT build $API_SERVICE"

log "project        : $PROJECT"
log "volume         : $VOLUME"
log "archive        : $ARCHIVE"

# -----------------------------------------------------------------------------
# One-off helper container: App 3's image, App 3's volume, removed on exit.
#
#   app3_helper            runs as the image's own user (node)
#   app3_helper_root       runs as root, needed only to chown the restored files
#
# --rm removes exactly this container. No other container is touched.
# -----------------------------------------------------------------------------
app3_helper() {
    docker run --rm -i \
        -v "$VOLUME":"$DATA_DIR" \
        -w /app "$API_IMAGE" "$@"
}

app3_helper_root() {
    docker run --rm -i --user 0:0 \
        -v "$VOLUME":"$DATA_DIR" \
        -w /app "$API_IMAGE" "$@"
}

# Same, plus the host staging directory mounted read-only at /restore.
app3_helper_root_with_stage() {
    docker run --rm -i --user 0:0 \
        -v "$VOLUME":"$DATA_DIR" \
        -v "$STAGE":/restore:ro \
        -w /app "$API_IMAGE" "$@"
}

# =============================================================================
# PHASE 1 — validation. Nothing is stopped and nothing is written.
# =============================================================================

# --- 1. archive readable, correct shape --------------------------------------
log "validating archive"
tar -tzf "$ARCHIVE" >/dev/null 2>&1 || die "not a readable tar.gz: $ARCHIVE"

MEMBERS="$(tar -tzf "$ARCHIVE")"
printf '%s\n' "$MEMBERS" | grep -q '^gov\.db$' \
    || die "archive does not contain gov.db at its top level — is this an App 3 backup?"

# --- 2. checksum sidecar, when the backup wrote one --------------------------
if [ -f "${ARCHIVE}.sha256" ] && command -v sha256sum >/dev/null 2>&1; then
    log "verifying checksum sidecar"
    ( cd "$(dirname "$ARCHIVE")" && sha256sum -c "$(basename "$ARCHIVE").sha256" >/dev/null 2>&1 ) \
        || die "checksum mismatch — the archive is corrupt or truncated"
    log "checksum       : ok"
else
    warn "no .sha256 sidecar found; skipping checksum verification"
fi

# --- 3. extract to host staging ----------------------------------------------
STAGE="$(mktemp -d "${TMPDIR:-/tmp}/${PROJECT}-restore-XXXXXX")" \
    || die "could not create a staging directory"
log "staging        : $STAGE"

tar -xzf "$ARCHIVE" -C "$STAGE" || die "could not extract the archive"
[ -f "$STAGE/gov.db" ] || die "gov.db missing after extraction"

if [ -f "$STAGE/MANIFEST" ]; then
    log "manifest:"
    sed 's/^/               | /' "$STAGE/MANIFEST"
fi

# --- 4. SQLite magic header --------------------------------------------------
# Cheap local check before spending a container on it. Every SQLite database
# begins with the 16-byte string "SQLite format 3\0".
log "checking SQLite file header"
MAGIC="$(LC_ALL=C head -c 15 "$STAGE/gov.db" 2>/dev/null || true)"
[ "$MAGIC" = "SQLite format 3" ] \
    || die "staged gov.db is not a SQLite database (header reads '$MAGIC'). Nothing has been stopped or changed."

# --- 5. authoritative integrity + schema check, inside an App 3 container ----
# A valid header is not a valid database. PRAGMA integrity_check walks the whole
# b-tree. The schema probe additionally confirms this is an App 3 database and
# not some other SQLite file that happens to be intact.
log "running PRAGMA integrity_check on the staged database"

VERIFY_JS=$(cat <<'JSEOF'
const Database = require('better-sqlite3');
const db = new Database(process.argv[1], { readonly: true, fileMustExist: true });

const integrity = db.pragma('integrity_check', { simple: true });
if (integrity !== 'ok') {
  console.error('integrity_check failed: ' + integrity);
  process.exit(3);
}

// Tables that only an Application 3 database has. Restoring an unrelated but
// structurally valid SQLite file would otherwise succeed and then fail at boot.
const required = ['app_user', 'role', 'permission', 'cp_petition', 'kb_act', 'system_config'];
const missing = [];
for (const t of required) {
  const row = db.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?').get('table', t);
  if (row === undefined) missing.push(t);
}
if (missing.length > 0) {
  console.error('not an Application 3 database; missing tables: ' + missing.join(', '));
  process.exit(4);
}

const users = db.prepare('SELECT COUNT(*) AS n FROM app_user').get().n;
const petitions = db.prepare('SELECT COUNT(*) AS n FROM cp_petition').get().n;
const acts = db.prepare('SELECT COUNT(*) AS n FROM kb_act').get().n;
db.close();

console.log('integrity=ok users=' + users + ' petitions=' + petitions + ' acts=' + acts);
JSEOF
)

VERIFY_OUT="$(docker run --rm -i -v "$STAGE":/restore:ro -w /app "$API_IMAGE" \
        node --input-type=commonjs -e "$VERIFY_JS" /restore/gov.db)" \
    || die "staged database failed validation. Nothing has been stopped or changed."

log "validation ok  : $VERIFY_OUT"

# --- confirmation -------------------------------------------------------------
if [ "$ASSUME_YES" != "yes" ]; then
    if [ -t 0 ]; then
        printf '[restore] This will replace gov.db and uploads/ in volume %s. Type yes to continue: ' "$VOLUME"
        read -r reply
        [ "$reply" = "yes" ] || die "aborted by operator. Nothing has been stopped or changed."
    else
        die "refusing to run non-interactively without --yes. Nothing has been stopped or changed."
    fi
fi

# =============================================================================
# PHASE 2 — apply. From here a failure triggers rollback.
# =============================================================================

rollback() {
    warn "attempting rollback from $PRE_RESTORE_DIR"
    if app3_helper_root sh -c "
set -e
if [ -d '$PRE_RESTORE_DIR' ]; then
    rm -f '$DATA_DIR/gov.db' '$DATA_DIR/gov.db-wal' '$DATA_DIR/gov.db-shm'
    rm -rf '$DATA_DIR/uploads'
    [ -e '$PRE_RESTORE_DIR/gov.db' ] && mv '$PRE_RESTORE_DIR/gov.db' '$DATA_DIR/gov.db' || true
    [ -e '$PRE_RESTORE_DIR/gov.db-wal' ] && mv '$PRE_RESTORE_DIR/gov.db-wal' '$DATA_DIR/gov.db-wal' || true
    [ -e '$PRE_RESTORE_DIR/gov.db-shm' ] && mv '$PRE_RESTORE_DIR/gov.db-shm' '$DATA_DIR/gov.db-shm' || true
    [ -d '$PRE_RESTORE_DIR/uploads' ] && mv '$PRE_RESTORE_DIR/uploads' '$DATA_DIR/uploads' || true
    chown -R node:node '$DATA_DIR'
    rmdir '$PRE_RESTORE_DIR' 2>/dev/null || true
fi
"; then
        warn "rollback completed — the previous data is back in place"
        docker compose -p "$PROJECT" up -d "$API_SERVICE" "$WEB_SERVICE" >/dev/null 2>&1 \
            && warn "App 3 services restarted on the previous data" \
            || warn "could not restart App 3. Run: docker compose -p $PROJECT up -d $API_SERVICE $WEB_SERVICE"
    else
        warn "ROLLBACK FAILED. App 3 data is left in place under $PRE_RESTORE_DIR inside volume $VOLUME."
        warn "Recover manually with:"
        warn "  docker run --rm -it -v $VOLUME:$DATA_DIR --user 0:0 $API_IMAGE sh"
        warn "Applications 1 and 2 are unaffected: nothing in this script addresses their"
        warn "projects, volumes, images or containers."
    fi
}

fail_after_stop() {
    warn "$1"
    rollback
    exit 1
}

# --- 6. stop ONLY the App 3 services -----------------------------------------
# Named individually and filtered by project. `stop` keeps the containers and
# the network; it is not `down`, which would remove them.
log "stopping App 3 services: $API_SERVICE $WEB_SERVICE (project $PROJECT only)"
docker compose -p "$PROJECT" stop "$API_SERVICE" "$WEB_SERVICE" \
    || die "could not stop App 3 services. Nothing has been changed in the volume."
SERVICES_STOPPED=yes

# --- 7/8/9. swap the contents, in one throwaway container --------------------
log "moving current data aside, then installing the restored data"

app3_helper_root_with_stage sh -c "
set -e

mkdir -p '$PRE_RESTORE_DIR'

# Keep the outgoing data inside the volume so rollback needs no host round-trip.
for f in gov.db gov.db-wal gov.db-shm; do
    [ -e '$DATA_DIR/'\$f ] && mv '$DATA_DIR/'\$f '$PRE_RESTORE_DIR/'\$f || true
done
[ -d '$DATA_DIR/uploads' ] && mv '$DATA_DIR/uploads' '$PRE_RESTORE_DIR/uploads' || true

# Install the restored database. No -wal or -shm is written: the archived
# database came from VACUUM INTO and already contains everything the old WAL
# held. Any stale sidecar was moved aside above, never left beside a new file.
cp /restore/gov.db '$DATA_DIR/gov.db'

# Uploads. An archive from a deployment that had never received a document
# legitimately contains no uploads directory.
if [ -d /restore/uploads ]; then
    cp -a /restore/uploads '$DATA_DIR/uploads'
else
    mkdir -p '$DATA_DIR/uploads'
fi

# The entrypoint seeds only when this marker is absent, and re-seeding would
# reset the citizen1 and gro passwords to their published defaults. A restored
# database is seeded by definition, so assert the marker.
if [ ! -f '$DATA_DIR/.seeded' ]; then
    echo '$TS  restored by restore.sh' > '$DATA_DIR/.seeded'
fi

# Ownership and permissions. The API runs as the image's node user; root owns
# nothing it needs to write. 600/700 because this database holds citizen PII and
# the uploads are scanned identity documents.
chown -R node:node '$DATA_DIR'
chmod 700 '$DATA_DIR' '$DATA_DIR/uploads'
chmod 600 '$DATA_DIR/gov.db'
[ -f '$DATA_DIR/.seeded' ] && chmod 640 '$DATA_DIR/.seeded' || true
" || fail_after_stop "could not install the restored data into volume $VOLUME"

# --- 10. re-verify in place, as the runtime user -----------------------------
# Proves the file is intact AND readable by the account the API actually uses.
log "re-verifying the restored database in place"
INPLACE="$(app3_helper node --input-type=commonjs -e "$VERIFY_JS" "$DATA_DIR/gov.db")" \
    || fail_after_stop "the restored database failed verification in place"
log "in-place ok    : $INPLACE"

# --- 11. start App 3 again ----------------------------------------------------
log "starting App 3 services: $API_SERVICE $WEB_SERVICE"
docker compose -p "$PROJECT" up -d "$API_SERVICE" "$WEB_SERVICE" \
    || fail_after_stop "could not start App 3 services after restore"

# Wait for the API to report healthy on App 3's own loopback port.
log "waiting for $HEALTH_URL"
i=0
HEALTHY=no
while [ "$i" -lt 30 ]; do
    if command -v curl >/dev/null 2>&1; then
        curl -fsS -m 3 "$HEALTH_URL" >/dev/null 2>&1 && { HEALTHY=yes; break; }
    elif command -v wget >/dev/null 2>&1; then
        wget -q -T 3 -O /dev/null "$HEALTH_URL" && { HEALTHY=yes; break; }
    else
        warn "neither curl nor wget is available; skipping the health probe"
        HEALTHY=skipped
        break
    fi
    i=$((i + 1))
    sleep 2
done

if [ "$HEALTHY" = "no" ]; then
    warn "App 3 did not report healthy within 60s."
    warn "Inspect with: docker compose -p $PROJECT logs --tail=100 $API_SERVICE"
    warn "The restored data is in place; the previous data is still at $PRE_RESTORE_DIR"
    warn "inside volume $VOLUME. Applications 1 and 2 are unaffected."
    exit 1
fi

log "health         : $HEALTHY"
log "SUCCESS        : restore complete"
log ""
log "The previous data was kept at $PRE_RESTORE_DIR inside volume $VOLUME."
log "Once you are satisfied, reclaim that space with:"
log "  docker run --rm --user 0:0 -v $VOLUME:$DATA_DIR $API_IMAGE rm -rf $PRE_RESTORE_DIR"

exit 0
