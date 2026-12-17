#!/bin/sh
# =============================================================================
# Application 3 — citizen-petition-ai-poc — BACKUP
#
# Produces one timestamped tar.gz containing a consistent snapshot of the only
# persistent state App 3 has:
#
#     gov.db      the SQLite database (users, petitions, analyses, audit log,
#                 knowledge base, chat history)
#     uploads/    every original citizen document that was uploaded
#     MANIFEST    provenance and integrity metadata, written at capture time
#
# -----------------------------------------------------------------------------
# EVERYTHING HERE IS SCOPED TO APPLICATION 3. Nothing it runs can observe or
# affect another stack on this host:
#
#   compose project   citizen-petition-ai-poc     (always passed as -p)
#   service           api                         (named explicitly, never "all")
#   named volume      citizen_petition_data       (named explicitly)
#   image             citizen-petition-ai-poc-api:latest
#   paths             /app/server/data/gov.db, /app/server/data/uploads
#
# Applications 1 (ai-petition-generator, :8000) and 2 (post-design-generator,
# :8100/:8101) own different projects, volumes, images and containers. No
# command below is global: there is no `docker compose down`, no
# `docker stop $(docker ps -q)`, no `system prune`, no `volume prune` and no
# `image prune`. Every docker invocation names an App 3 resource.
#
# This script is READ-ONLY with respect to the live database. It never deletes,
# moves, truncates or rewrites gov.db.
#
# -----------------------------------------------------------------------------
# WHY VACUUM INTO, AND WHY A PLAIN cp IS WRONG
#
# The database runs in WAL mode (journal_mode = WAL, set in core/db.ts). In WAL
# mode a committed transaction may live entirely in gov.db-wal and not yet be in
# gov.db. So:
#
#   cp gov.db backup.db          loses every committed change still in the WAL,
#                                and can capture a page-torn file if a writer is
#                                mid-checkpoint. It is not a backup, it is a
#                                coin toss.
#
#   cp gov.db gov.db-wal ...     is better but still races: the three files are
#                                copied at three different instants.
#
# VACUUM INTO takes a read transaction, so it sees one consistent snapshot
# INCLUDING everything in the WAL, and writes a fresh, defragmented database
# file. Readers and writers continue uninterrupted, and the source is never
# modified. It is SQLite's own recommended online-backup mechanism.
#
# The snapshot is written to /tmp INSIDE the container, never into the volume,
# so a backup cannot inflate the thing it is backing up.
#
# -----------------------------------------------------------------------------
# USAGE
#
#   ./backup.sh [output-directory]        default: ./backups
#
#   BACKUP_KEEP=14 ./backup.sh /var/backups/app3
#       optional retention. When set to a positive integer, prunes the OLDEST
#       backups in the output directory beyond that many, matching ONLY this
#       project's filename prefix. Unset (the default) prunes nothing.
#
# Exit status is 0 only when the archive exists, lists the expected members and
# its integrity check passed.
# =============================================================================

set -eu

# --- App 3 identity. Nothing outside this block names a docker resource. -----
PROJECT="citizen-petition-ai-poc"
API_SERVICE="api"
VOLUME="citizen_petition_data"
API_IMAGE="citizen-petition-ai-poc-api:latest"

DATA_DIR="/app/server/data"          # the volume mount point inside a container
DB_IN_CONTAINER="$DATA_DIR/gov.db"
UPLOADS_DIR_NAME="uploads"

OUT_DIR="${1:-./backups}"
TS="$(date -u '+%Y%m%d-%H%M%S')"
STAMP="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
ARCHIVE_NAME="${PROJECT}-${TS}.tar.gz"

# Snapshot staging inside the container: /tmp, deliberately NOT the volume.
WORK_IN_CONTAINER="/tmp/${PROJECT}-backup-${TS}"

log()  { printf '[backup] %s\n' "$*"; }
warn() { printf '[backup] WARNING: %s\n' "$*" >&2; }
die()  { printf '[backup] FATAL: %s\n' "$*" >&2; exit 1; }

# -----------------------------------------------------------------------------
# Preconditions
# -----------------------------------------------------------------------------
command -v docker >/dev/null 2>&1 || die "docker is not on PATH"

if docker compose version >/dev/null 2>&1; then
    :
else
    die "docker compose (v2) is required"
fi

mkdir -p "$OUT_DIR" || die "cannot create output directory $OUT_DIR"
[ -w "$OUT_DIR" ] || die "output directory $OUT_DIR is not writable"

ARCHIVE="$OUT_DIR/$ARCHIVE_NAME"
[ -e "$ARCHIVE" ] && die "refusing to overwrite an existing archive: $ARCHIVE"

# -----------------------------------------------------------------------------
# Is the App 3 API container running?
#
# `compose ps -q` is filtered by -p and by the service name, so it can only ever
# report on App 3's own container.
# -----------------------------------------------------------------------------
api_running() {
    _id="$(docker compose -p "$PROJECT" ps -q "$API_SERVICE" 2>/dev/null || true)"
    [ -n "$_id" ] || return 1
    [ "$(docker inspect -f '{{.State.Running}}' "$_id" 2>/dev/null || echo false)" = "true" ]
}

# -----------------------------------------------------------------------------
# Run a command inside an App 3 container that has the App 3 volume mounted.
#
# Preferred path is `exec` into the RUNNING api container, which is what the
# deployment standard asks for: the snapshot is taken by the same process family
# that holds the database open, so WAL state is seen exactly as it is.
#
# The fallback starts ONE throwaway container from App 3's own image with App 3's
# own volume, used only when the API is stopped (for example, taking a safety
# copy immediately before a restore). --rm removes that one container and
# nothing else.
# -----------------------------------------------------------------------------
app3_run() {
    if [ "$API_IS_UP" = "yes" ]; then
        docker compose -p "$PROJECT" exec -T "$API_SERVICE" "$@"
    else
        docker run --rm -i \
            -v "$VOLUME":"$DATA_DIR" \
            -w /app \
            "$API_IMAGE" "$@"
    fi
}

if api_running; then
    API_IS_UP=yes
    log "App 3 API container is running — snapshotting from inside it"
else
    API_IS_UP=no
    warn "App 3 API container is not running"
    warn "falling back to a one-off container from $API_IMAGE on volume $VOLUME"
    docker image inspect "$API_IMAGE" >/dev/null 2>&1 \
        || die "image $API_IMAGE not found. Start the stack, or build it first: docker compose -p $PROJECT build $API_SERVICE"
fi

# -----------------------------------------------------------------------------
# The snapshot program.
#
# Held in a quoted heredoc so the shell performs no expansion on it — the JS is
# passed to node verbatim. better-sqlite3 is already a production dependency of
# the server workspace and is present in the image; nothing is installed.
#
#   argv[1]  destination path for the snapshot
#   argv[2]  source database path
# -----------------------------------------------------------------------------
SNAPSHOT_JS=$(cat <<'JSEOF'
const fs = require('fs');
const Database = require('better-sqlite3');

const dest = process.argv[1];
const src  = process.argv[2];

if (!fs.existsSync(src)) {
  console.error('source database does not exist: ' + src);
  process.exit(2);
}

// Read-only handle. The live database is never written, never checkpointed and
// never moved by this script.
const db = new Database(src, { readonly: true, fileMustExist: true, timeout: 10000 });

const mode = db.pragma('journal_mode', { simple: true });

// VACUUM INTO runs inside a read transaction, so the snapshot is a single
// consistent point in time that INCLUDES everything sitting in the -wal file.
// Parameter binding is supported here; the literal form is a fallback for
// builds that reject a bound parameter in this statement.
try {
  db.prepare('VACUUM INTO ?').run(dest);
} catch (e) {
  db.exec("VACUUM INTO '" + dest.replace(/'/g, "''") + "'");
}
db.close();

// Verify the SNAPSHOT, not the source: that is the artefact being kept.
const snap = new Database(dest, { readonly: true, fileMustExist: true });
const integrity = snap.pragma('integrity_check', { simple: true });
const counts = {};
for (const t of ['app_user', 'cp_petition', 'cp_document', 'kb_act', 'audit_log']) {
  try {
    counts[t] = snap.prepare('SELECT COUNT(*) AS n FROM ' + t).get().n;
  } catch (e) {
    counts[t] = 'n/a';
  }
}
snap.close();

if (integrity !== 'ok') {
  console.error('snapshot failed integrity_check: ' + integrity);
  process.exit(3);
}

console.log(JSON.stringify({
  source_journal_mode: mode,
  integrity_check: integrity,
  bytes: fs.statSync(dest).size,
  counts: counts,
}));
JSEOF
)

# -----------------------------------------------------------------------------
# 1. Take the snapshot
# -----------------------------------------------------------------------------
log "project        : $PROJECT"
log "volume         : $VOLUME"
log "database       : $DB_IN_CONTAINER"
log "archive        : $ARCHIVE"

app3_run sh -c "mkdir -p '$WORK_IN_CONTAINER'" \
    || die "could not create the staging directory inside the container"

log "running VACUUM INTO (online, consistent, WAL-aware)"

SNAP_JSON="$(app3_run node --input-type=commonjs -e "$SNAPSHOT_JS" \
        "$WORK_IN_CONTAINER/gov.db" "$DB_IN_CONTAINER")" || {
    app3_run sh -c "rm -rf '$WORK_IN_CONTAINER'" >/dev/null 2>&1 || true
    die "VACUUM INTO failed — no archive was written, and the live database is untouched"
}

log "snapshot ok    : $SNAP_JSON"

# -----------------------------------------------------------------------------
# 2. Write the manifest beside the snapshot, inside the container
# -----------------------------------------------------------------------------
app3_run sh -c "
set -e
cd '$WORK_IN_CONTAINER'
{
  echo 'application      : Application 3 — citizen-petition-ai-poc'
  echo 'compose_project  : $PROJECT'
  echo 'volume           : $VOLUME'
  echo 'created_at_utc   : $STAMP'
  echo 'method           : sqlite VACUUM INTO (online snapshot, WAL-aware)'
  echo 'source_database  : $DB_IN_CONTAINER'
  echo \"snapshot_sha256  : \$(sha256sum gov.db | cut -d' ' -f1)\"
  echo \"snapshot_bytes   : \$(wc -c < gov.db | tr -d ' ')\"
  echo \"uploads_files    : \$(find '$DATA_DIR/$UPLOADS_DIR_NAME' -type f 2>/dev/null | wc -l | tr -d ' ')\"
  echo \"uploads_bytes    : \$(du -sb '$DATA_DIR/$UPLOADS_DIR_NAME' 2>/dev/null | cut -f1)\"
  echo 'snapshot_detail  : $SNAP_JSON'
} > MANIFEST
" || {
    app3_run sh -c "rm -rf '$WORK_IN_CONTAINER'" >/dev/null 2>&1 || true
    die "could not write the manifest"
}

# -----------------------------------------------------------------------------
# 3. Stream the archive out to the host
#
# Two -C options so the archive contains exactly two top-level members:
#   gov.db      from the snapshot staging directory
#   uploads/    from the live volume (ordinary files; no consistency problem —
#               documents are written once with a random name and never mutated)
# -----------------------------------------------------------------------------
log "streaming archive to the host"

if app3_run tar -czf - \
        -C "$WORK_IN_CONTAINER" gov.db MANIFEST \
        -C "$DATA_DIR" "$UPLOADS_DIR_NAME" > "$ARCHIVE"; then
    :
else
    rm -f "$ARCHIVE"
    app3_run sh -c "rm -rf '$WORK_IN_CONTAINER'" >/dev/null 2>&1 || true
    die "tar stream failed — partial archive removed"
fi

# Always clear the container staging directory; it lives in /tmp, not the volume.
app3_run sh -c "rm -rf '$WORK_IN_CONTAINER'" >/dev/null 2>&1 \
    || warn "could not remove $WORK_IN_CONTAINER inside the container (it is in /tmp and is ephemeral)"

# -----------------------------------------------------------------------------
# 4. Verify the artefact on the host before declaring success
# -----------------------------------------------------------------------------
[ -s "$ARCHIVE" ] || { rm -f "$ARCHIVE"; die "archive is empty"; }

tar -tzf "$ARCHIVE" >/dev/null 2>&1 || { rm -f "$ARCHIVE"; die "archive is not a readable tar.gz"; }

MEMBERS="$(tar -tzf "$ARCHIVE")"
printf '%s\n' "$MEMBERS" | grep -q '^gov\.db$'   || { rm -f "$ARCHIVE"; die "archive does not contain gov.db"; }
printf '%s\n' "$MEMBERS" | grep -q '^MANIFEST$'  || { rm -f "$ARCHIVE"; die "archive does not contain MANIFEST"; }
printf '%s\n' "$MEMBERS" | grep -q "^${UPLOADS_DIR_NAME}" || warn "archive contains no uploads entries (an empty uploads directory is normal on a new deployment)"

if command -v sha256sum >/dev/null 2>&1; then
    ( cd "$OUT_DIR" && sha256sum "$ARCHIVE_NAME" > "${ARCHIVE_NAME}.sha256" ) \
        && log "checksum       : ${ARCHIVE_NAME}.sha256"
fi

SIZE="$(wc -c < "$ARCHIVE" | tr -d ' ')"
log "SUCCESS        : $ARCHIVE ($SIZE bytes)"
log "restore with   : ./restore.sh $ARCHIVE"

# -----------------------------------------------------------------------------
# 5. Optional retention
#
# Off unless BACKUP_KEEP is a positive integer. Only ever considers files in the
# chosen output directory whose name starts with this project's prefix, so it
# cannot touch another application's backups even if they share a directory.
# -----------------------------------------------------------------------------
if [ -n "${BACKUP_KEEP:-}" ]; then
    case "$BACKUP_KEEP" in
        ''|*[!0-9]*) warn "BACKUP_KEEP is not a number, skipping retention" ;;
        0)           log "retention      : disabled (BACKUP_KEEP=0)" ;;
        *)
            log "retention      : keeping the newest $BACKUP_KEEP ${PROJECT}-*.tar.gz"
            # Newest first, drop the ones to keep, delete the remainder.
            ls -1t "$OUT_DIR"/"${PROJECT}"-*.tar.gz 2>/dev/null \
              | tail -n +"$((BACKUP_KEEP + 1))" \
              | while IFS= read -r old; do
                    log "retention      : removing $(basename "$old")"
                    rm -f "$old" "${old}.sha256"
                done
            ;;
    esac
fi

exit 0
