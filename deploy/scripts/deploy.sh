#!/bin/sh
# =============================================================================
# Application 3 — citizen-petition-ai-poc — EC2 DEPLOY
#
# Runs ON THE EC2 HOST, invoked over SSH by .github/workflows/deploy.yml.
# It never builds anything: this box is a shared t3.medium and image builds
# belong on the GitHub-hosted runner. It only pulls SHA-tagged images.
#
#     sh deploy.sh <image-tag>          e.g. sh deploy.sh sha-1a2b3c4...
#
# -----------------------------------------------------------------------------
# APP 3 SCOPE. Every mutating command below names an App 3 resource:
#
#   compose project   citizen-petition-ai-poc   (always passed as -p)
#   compose file      docker-compose.prod.yml   (always passed as -f)
#   services          api, web                  (always named individually)
#   volume            citizen_petition_data
#   images            subashawsdevops/citizen-petition-ai-poc-{api,web}
#   host ports        127.0.0.1:8200, 127.0.0.1:8201
#
# NONE OF THESE APPEAR ANYWHERE IN THIS FILE:
#   docker compose down            docker system prune
#   docker volume prune            docker image prune -af
#   docker stop $(docker ps -q)    docker rm -f $(docker ps -aq)
#
# App 1 and App 2 are referenced in exactly one way — READ-ONLY, via
# `docker ps -a --filter name=...` — to prove this deployment did not disturb
# them. Nothing here stops, restarts, removes or reconfigures them, and if one
# of them is already down this script warns and carries on rather than blocking
# an unrelated release.
#
# -----------------------------------------------------------------------------
# ORDER: verify, then pull, then swap, then verify again.
#
#   1  preflight: docker, compose file, .env, disk, RAM
#   2  port check — free, or already held by App 3's own container. NEVER kills
#      whatever is holding a port; an unexpected occupant fails the deploy.
#   3  snapshot App 1 / App 2 container state
#   4  compose config validation
#   5  pull the exact SHA-tagged images
#   6  record the outgoing tag, then rewrite ONLY the IMAGE_TAG line of .env
#   7  up -d --no-build api web
#   8  wait for API health, then frontend, then container states
#   9  re-snapshot App 1 / App 2 and diff
#  10  scoped image retention
#
# A failure at 7 or later rolls App 3 back to the previous tag. A failure before
# 7 changes nothing at all.
# =============================================================================

set -eu

# --- App 3 identity ----------------------------------------------------------
PROJECT="citizen-petition-ai-poc"
APP_DIR="${APP_DIR:-/opt/apps/citizen-petition-ai-poc}"
COMPOSE_FILE="$APP_DIR/docker-compose.prod.yml"
ENV_FILE="$APP_DIR/.env"

API_SERVICE="api"
WEB_SERVICE="web"
API_REPO="subashawsdevops/citizen-petition-ai-poc-api"
WEB_REPO="subashawsdevops/citizen-petition-ai-poc-web"

API_PORT="8201"
WEB_PORT="8200"
API_HEALTH="http://127.0.0.1:${API_PORT}/api/health"
WEB_HEALTH="http://127.0.0.1:${WEB_PORT}/healthz"

# Read-only sentinels. Used with `docker ps --filter` only, never mutated.
OTHER_APP_CONTAINERS="ai-petition-generator postdesign-frontend postdesign-backend"

# Tunables
MIN_FREE_RAM_MB="${MIN_FREE_RAM_MB:-600}"
MIN_FREE_DISK_MB="${MIN_FREE_DISK_MB:-3000}"
HEALTH_TIMEOUT_S="${HEALTH_TIMEOUT_S:-180}"
KEEP_IMAGES="${KEEP_IMAGES:-3}"

TS="$(date -u '+%Y%m%d-%H%M%S')"
STATE_BEFORE="/tmp/${PROJECT}-others-before.$$"
STATE_AFTER="/tmp/${PROJECT}-others-after.$$"

log()  { printf '[deploy] %s\n' "$*"; }
warn() { printf '[deploy] WARNING: %s\n' "$*" >&2; }
die()  { printf '[deploy] FATAL: %s\n' "$*" >&2; exit 1; }

cleanup() { rm -f "$STATE_BEFORE" "$STATE_AFTER"; return 0; }
trap cleanup EXIT INT TERM

NEW_TAG="${1:-}"
[ -n "$NEW_TAG" ] || die "usage: $0 <image-tag>   (for example sha-1a2b3c4)"

PREVIOUS_TAG=""
SWAPPED=no

dc() { docker compose -p "$PROJECT" -f "$COMPOSE_FILE" "$@"; }

# =============================================================================
# 1. Preflight
# =============================================================================
log "project        : $PROJECT"
log "app dir        : $APP_DIR"
log "target tag     : $NEW_TAG"

command -v docker >/dev/null 2>&1 || die "docker is not on PATH"
docker compose version >/dev/null 2>&1 || die "docker compose (v2) is required"
[ -f "$COMPOSE_FILE" ] || die "missing $COMPOSE_FILE"
[ -f "$ENV_FILE" ] || die "missing $ENV_FILE — production secrets live on this host and are never shipped from CI"
[ -f "$APP_DIR/entrypoint.sh" ] || die "missing $APP_DIR/entrypoint.sh (bind-mounted by the api service)"

# --- RAM ---------------------------------------------------------------------
if command -v free >/dev/null 2>&1; then
    FREE_MB="$(free -m | awk '/^Mem:/ {print ($7 != "" ? $7 : $4)}')"
    log "available RAM  : ${FREE_MB} MB (floor ${MIN_FREE_RAM_MB} MB)"
    [ "${FREE_MB:-0}" -ge "$MIN_FREE_RAM_MB" ] \
        || die "only ${FREE_MB} MB RAM available. App 3 is capped at 1.5 GB and shares this host; refusing to deploy."
else
    warn "free(1) unavailable — skipping the RAM check"
fi

# --- disk --------------------------------------------------------------------
DISK_MB="$(df -Pm "$APP_DIR" | awk 'NR==2 {print $4}')"
log "free disk      : ${DISK_MB} MB on $(df -P "$APP_DIR" | awk 'NR==2 {print $6}') (floor ${MIN_FREE_DISK_MB} MB)"
[ "${DISK_MB:-0}" -ge "$MIN_FREE_DISK_MB" ] \
    || die "only ${DISK_MB} MB free. The API image alone is ~1 GB; refusing to deploy and fill a shared disk."

# =============================================================================
# 2. Port check — verify, never seize
# =============================================================================
port_in_use() {
    _p="$1"
    if command -v ss >/dev/null 2>&1; then
        ss -ltn 2>/dev/null | awk '{print $4}' | grep -q ":${_p}\$"
    elif command -v netstat >/dev/null 2>&1; then
        netstat -ltn 2>/dev/null | awk '{print $4}' | grep -q ":${_p}\$"
    else
        warn "neither ss nor netstat is available — cannot inspect port ${_p}"
        return 1
    fi
}

# Is the listener App 3's own container for this service?
port_held_by_app3() {
    _p="$1"; _svc="$2"
    _cid="$(dc ps -q "$_svc" 2>/dev/null || true)"
    [ -n "$_cid" ] || return 1
    docker port "$_cid" 2>/dev/null | grep -q ":${_p}\$"
}

check_port() {
    _p="$1"; _svc="$2"
    if ! port_in_use "$_p"; then
        log "port $_p       : free"
        return 0
    fi
    if port_held_by_app3 "$_p" "$_svc"; then
        log "port $_p       : held by App 3's own $_svc container (a redeploy, as expected)"
        return 0
    fi
    # Deliberately no kill, no fuser -k, no docker stop. Something unexpected is
    # listening; that is a decision for a human, not for a pipeline.
    die "port $_p is occupied by a process that is not App 3's $_svc container.
       Refusing to deploy, and NOT terminating the occupant.
       Identify it with:  sudo ss -ltnp | grep :$_p
       App 3 owns 8200-8299. If another application has taken $_p, resolve that first."
}

check_port "$WEB_PORT" "$WEB_SERVICE"
check_port "$API_PORT" "$API_SERVICE"

# =============================================================================
# 3. Snapshot the other applications (READ-ONLY)
# =============================================================================
snapshot_others() {
    for _c in $OTHER_APP_CONTAINERS; do
        _row="$(docker ps -a --filter "name=^${_c}$" --format '{{.State}}|{{.Image}}|{{.CreatedAt}}' 2>/dev/null || true)"
        printf '%s\t%s\n' "$_c" "${_row:-<absent>}"
    done
}

snapshot_others > "$STATE_BEFORE"
log "other applications before deploy:"
sed 's/^/               | /' "$STATE_BEFORE"

while IFS="$(printf '\t')" read -r _name _state; do
    [ "$_state" = "<absent>" ] && warn "$_name is not present on this host (App 3 will deploy regardless)"
done < "$STATE_BEFORE"

# =============================================================================
# 4. Compose configuration validation
# =============================================================================
log "validating App 3 compose configuration"
IMAGE_TAG="$NEW_TAG" dc config -q \
    || die "docker-compose.prod.yml failed validation with IMAGE_TAG=$NEW_TAG. Nothing has been changed."

# =============================================================================
# 5. Pull the exact SHA-tagged images
# =============================================================================
log "pulling $API_REPO:$NEW_TAG"
docker pull "$API_REPO:$NEW_TAG" >/dev/null \
    || die "could not pull $API_REPO:$NEW_TAG. Nothing has been changed."

log "pulling $WEB_REPO:$NEW_TAG"
docker pull "$WEB_REPO:$NEW_TAG" >/dev/null \
    || die "could not pull $WEB_REPO:$NEW_TAG. Nothing has been changed."

# =============================================================================
# 6. Record the outgoing tag, then rewrite ONLY the IMAGE_TAG line
# =============================================================================
current_tag() {
    grep '^IMAGE_TAG=' "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- || true
}

# Rewrites one line. `cat >` rather than `mv` so the file keeps its own inode,
# owner and 600 permissions — this file holds JWT_SECRET and the AI keys.
set_image_tag() {
    _tag="$1"
    _tmp="$(mktemp)"
    awk -v t="$_tag" '
        /^IMAGE_TAG=/ { print "IMAGE_TAG=" t; found=1; next }
        { print }
        END { if (!found) print "IMAGE_TAG=" t }
    ' "$ENV_FILE" > "$_tmp"
    cat "$_tmp" > "$ENV_FILE"
    rm -f "$_tmp"
}

PREVIOUS_TAG="$(current_tag)"
if [ -n "$PREVIOUS_TAG" ]; then
    log "current tag    : $PREVIOUS_TAG"
else
    warn "no IMAGE_TAG found in .env — treating this as the first deploy (no rollback target)"
fi

cp -p "$ENV_FILE" "${ENV_FILE}.bak-${TS}" || warn "could not back up .env"
set_image_tag "$NEW_TAG"
SWAPPED=yes
log "IMAGE_TAG updated in .env (that line only; every other value untouched)"

# =============================================================================
# Rollback — App 3 only
# =============================================================================
rollback() {
    if [ "$SWAPPED" != "yes" ]; then
        warn "nothing was swapped; no rollback needed"
        return 0
    fi
    if [ -z "$PREVIOUS_TAG" ]; then
        warn "NO PREVIOUS TAG TO ROLL BACK TO — this was the first deploy."
        warn "App 3 is left as-is for inspection:"
        warn "  docker compose -p $PROJECT -f $COMPOSE_FILE logs --tail=200 $API_SERVICE"
        warn "Applications 1 and 2 are untouched: this script never stops or removes them."
        return 1
    fi

    warn "rolling App 3 back to $PREVIOUS_TAG (App 3 services only)"
    set_image_tag "$PREVIOUS_TAG"
    if dc up -d --no-build "$API_SERVICE" "$WEB_SERVICE" >/dev/null 2>&1; then
        warn "rollback started. Verify with: curl -fsS $API_HEALTH"
    else
        warn "ROLLBACK FAILED. Recover manually:"
        warn "  cd $APP_DIR && docker compose -p $PROJECT -f $COMPOSE_FILE up -d --no-build $API_SERVICE $WEB_SERVICE"
    fi
    warn "Applications 1 and 2 are unaffected — no command in this script addresses them."
    return 1
}

fail_after_swap() {
    warn "$1"
    rollback || true
    exit 1
}

# =============================================================================
# 7. Deploy — App 3 services only
#
# `up -d` recreates only the two named services. --no-build guarantees this host
# can never start a build. It is not `down`, so the network and the volume are
# left in place.
# =============================================================================
log "deploying App 3 services: $API_SERVICE $WEB_SERVICE"
dc up -d --no-build "$API_SERVICE" "$WEB_SERVICE" \
    || fail_after_swap "docker compose up failed"

# =============================================================================
# 8. Verify
# =============================================================================
http_ok() {
    if command -v curl >/dev/null 2>&1; then
        curl -fsS -m 5 "$1" >/dev/null 2>&1
    elif command -v wget >/dev/null 2>&1; then
        wget -q -T 5 -O /dev/null "$1"
    else
        return 2
    fi
}

wait_for() {
    _url="$1"; _label="$2"; _waited=0
    log "waiting for $_label ($_url)"
    while [ "$_waited" -lt "$HEALTH_TIMEOUT_S" ]; do
        if http_ok "$_url"; then
            log "$_label        : responding after ${_waited}s"
            return 0
        fi
        [ $? -eq 2 ] && { warn "neither curl nor wget available — skipping $_label probe"; return 0; }
        sleep 5
        _waited=$((_waited + 5))
    done
    return 1
}

wait_for "$API_HEALTH" "API health" \
    || fail_after_swap "API did not become healthy within ${HEALTH_TIMEOUT_S}s"

wait_for "$WEB_HEALTH" "frontend" \
    || fail_after_swap "frontend did not respond within ${HEALTH_TIMEOUT_S}s"

# Container-level state, which catches a process that answers HTTP but whose
# own healthcheck is failing.
for _svc in "$API_SERVICE" "$WEB_SERVICE"; do
    _cid="$(dc ps -q "$_svc" 2>/dev/null || true)"
    [ -n "$_cid" ] || fail_after_swap "App 3 service $_svc has no container after deploy"
    _running="$(docker inspect -f '{{.State.Running}}' "$_cid" 2>/dev/null || echo false)"
    _health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$_cid" 2>/dev/null || echo unknown)"
    log "$_svc            : running=$_running health=$_health"
    [ "$_running" = "true" ] || fail_after_swap "App 3 service $_svc is not running"
    case "$_health" in
        healthy|none|starting) : ;;
        *) fail_after_swap "App 3 service $_svc reports health=$_health" ;;
    esac
done

# Confirm the containers really are running the tag we asked for.
for _pair in "$API_SERVICE:$API_REPO" "$WEB_SERVICE:$WEB_REPO"; do
    _svc="${_pair%%:*}"; _repo="${_pair#*:}"
    _cid="$(dc ps -q "$_svc")"
    _img="$(docker inspect -f '{{.Config.Image}}' "$_cid" 2>/dev/null || echo '?')"
    [ "$_img" = "$_repo:$NEW_TAG" ] \
        || fail_after_swap "$_svc is running $_img, expected $_repo:$NEW_TAG"
    log "$_svc image      : $_img"
done

# =============================================================================
# 9. Confirm the other applications were not disturbed
# =============================================================================
snapshot_others > "$STATE_AFTER"
log "other applications after deploy:"
sed 's/^/               | /' "$STATE_AFTER"

if diff -u "$STATE_BEFORE" "$STATE_AFTER" >/dev/null 2>&1; then
    log "isolation      : App 1 / App 2 container state is byte-for-byte unchanged"
else
    warn "App 1 / App 2 state changed during this deploy:"
    diff -u "$STATE_BEFORE" "$STATE_AFTER" 2>&1 | sed 's/^/               | /' || true
    fail_after_swap "another application's containers changed during an App 3 deploy — rolling App 3 back and stopping"
fi

# =============================================================================
# 10. Scoped image retention
#
# Only ever considers the two App 3 repositories, and never the tag now running
# or the rollback target. `docker image rm` on a specific reference — not a
# prune. Failures are non-fatal: an image still in use simply refuses to go.
# =============================================================================
if [ "$KEEP_IMAGES" -gt 0 ] 2>/dev/null; then
    for _repo in "$API_REPO" "$WEB_REPO"; do
        docker images --format '{{.Tag}}\t{{.CreatedAt}}' "$_repo" 2>/dev/null \
          | sort -k2 -r | awk '{print $1}' \
          | grep -v '^<none>$' \
          | tail -n +"$((KEEP_IMAGES + 1))" \
          | while IFS= read -r _old; do
                [ "$_old" = "$NEW_TAG" ] && continue
                [ "$_old" = "$PREVIOUS_TAG" ] && continue
                log "retention      : removing $_repo:$_old"
                docker image rm "$_repo:$_old" >/dev/null 2>&1 || true
            done
    done
fi

log ""
log "SUCCESS        : App 3 is running $NEW_TAG"
log "  api          : http://127.0.0.1:${API_PORT}/api/health"
log "  web          : http://127.0.0.1:${WEB_PORT}/"
log "  rollback     : sh $APP_DIR/scripts/deploy.sh ${PREVIOUS_TAG:-<previous-tag>}"
exit 0
