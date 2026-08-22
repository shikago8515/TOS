#!/usr/bin/env bash
set -euo pipefail

ROOT="${TOS_ROOT:-$(pwd)}"
cd "$ROOT"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
SRC="$(cd "$SCRIPT_DIR/.." && pwd -P)"
MANIFEST="$SRC/deploy/manifest.json"
DEPLOY_ID="${DEPLOY_ID:-$(date +%Y%m%d%H%M%S)}"
BACKEND_HOST_DATA_DIR="${TOS_BACKEND_HOST_DATA_DIR:-$ROOT/data/backend}"
BACKEND_HOST_UPLOADS_DIR="${TOS_BACKEND_HOST_UPLOADS_DIR:-$ROOT/data/uploads}"
BACKEND_CONTAINER_DATA_DIR="${TOS_BACKEND_CONTAINER_DATA_DIR:-/app/data}"
BACKEND_APPROVED_HOST_ROOT="${TOS_BACKEND_APPROVED_HOST_ROOT:-$ROOT}"
VALIDATE_SHARED_UPLOADS="${TOS_BACKEND_VALIDATE_SHARED_UPLOADS:-1}"
PERSISTENCE_PREFLIGHT_ERROR="Backend data persistence preflight failed."
PERSISTENCE_VERIFICATION_ERROR="Backend data persistence verification failed."

fail_persistence_preflight() {
  echo "$PERSISTENCE_PREFLIGHT_ERROR" >&2
  exit 1
}

fail_persistence_verification() {
  echo "$PERSISTENCE_VERIFICATION_ERROR" >&2
  exit 1
}

read_single_nonempty_command_line() {
  local output_variable_name="$1"
  shift
  local output_file=""
  local -a output_lines=()

  if ! output_file="$(mktemp 2>/dev/null)"; then
    return 1
  fi
  if ! "$@" >"$output_file" 2>/dev/null; then
    rm -f "$output_file" >/dev/null 2>&1 || true
    return 1
  fi
  mapfile -t output_lines <"$output_file"
  rm -f "$output_file" >/dev/null 2>&1 || return 1
  if [ "${#output_lines[@]}" -ne 1 ] \
    || [ -z "${output_lines[0]}" ] \
    || [[ "${output_lines[0]}" == *[[:space:]]* ]]; then
    return 1
  fi
  printf -v "$output_variable_name" '%s' "${output_lines[0]}"
}

quarantine_backend_container() {
  local container_id="$1"
  local stopped_state=""
  local cleanup_failed=0

  if ! sudo docker update --restart=no "$container_id" >/dev/null 2>&1; then
    cleanup_failed=1
  fi
  if ! sudo docker stop "$container_id" >/dev/null 2>&1; then
    cleanup_failed=1
  fi
  if ! read_single_nonempty_command_line \
    stopped_state \
    sudo docker inspect --format '{{.State.Running}}' "$container_id"; then
    cleanup_failed=1
  elif [ "$stopped_state" != "false" ]; then
    cleanup_failed=1
  fi

  [ "$cleanup_failed" -eq 0 ]
}

wait_for_command() {
  local label="$1"
  shift
  local attempts="${TOS_VERIFY_RETRIES:-30}"
  local delay="${TOS_VERIFY_DELAY:-2}"
  local attempt=1

  until "$@"; do
    if [ "$attempt" -ge "$attempts" ]; then
      echo "Verification failed for $label after $attempts attempts" >&2
      return 1
    fi

    echo "Waiting for $label ($attempt/$attempts)" >&2
    sleep "$delay"
    attempt=$((attempt + 1))
  done
}

case "$VALIDATE_SHARED_UPLOADS" in
  0|1) ;;
  *) fail_persistence_preflight ;;
esac

test -f "$MANIFEST" || { echo "Missing manifest: $MANIFEST"; exit 1; }
test -f "$SRC/deploy/validate-backend-persistence.py" || {
  fail_persistence_preflight
}
test -d "$SRC/tms-backend" || { echo "Missing backend source in package"; exit 1; }
test -d "$SRC/tms-frontend" || { echo "Missing frontend source in package"; exit 1; }

VERSION="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$MANIFEST" | head -n 1)"
test -n "$VERSION" || { echo "Missing version in manifest"; exit 1; }

PERSISTENCE_VALIDATOR_ARGS=(
  --approved-host-root "$BACKEND_APPROVED_HOST_ROOT"
  --expected-host-dir "$BACKEND_HOST_DATA_DIR"
  --expected-container-dir "$BACKEND_CONTAINER_DATA_DIR"
)
case "$VALIDATE_SHARED_UPLOADS" in
  0) ;;
  1)
    PERSISTENCE_VALIDATOR_ARGS+=(
      --expected-shared-uploads-host-dir "$BACKEND_HOST_UPLOADS_DIR"
    )
    ;;
  *)
    fail_persistence_preflight
    ;;
esac
if ! python3 "$SRC/deploy/validate-backend-persistence.py" \
  --input-kind prepare \
  "${PERSISTENCE_VALIDATOR_ARGS[@]}" >/dev/null 2>&1; then
  fail_persistence_preflight
fi
if ! sudo docker compose -f docker-compose.tos.yml config --format json 2>/dev/null \
  | python3 "$SRC/deploy/validate-backend-persistence.py" \
    --input-kind compose \
    "${PERSISTENCE_VALIDATOR_ARGS[@]}" >/dev/null 2>&1; then
  fail_persistence_preflight
fi

mkdir -p backups .deploy_uploads/applied

cp -a tms-backend "backups/tms-backend.$DEPLOY_ID"
cp -a tms-frontend "backups/tms-frontend.$DEPLOY_ID"
if [ -f app-version.json ]; then
  cp -a app-version.json "backups/app-version.$DEPLOY_ID.json"
fi

rm -rf tms-backend/api tms-backend/data tms-backend/modules tms-backend/scripts tms-backend/templates tms-backend/utils
rm -f \
  tms-backend/app_version.py \
  tms-backend/main.py \
  tms-backend/backend_launcher.py \
  tms-backend/requirements.txt
cp -a "$SRC/tms-backend/api" tms-backend/
cp -a "$SRC/tms-backend/data" tms-backend/
cp -a "$SRC/tms-backend/modules" tms-backend/
cp -a "$SRC/tms-backend/scripts" tms-backend/
cp -a "$SRC/tms-backend/templates" tms-backend/
cp -a "$SRC/tms-backend/utils" tms-backend/
cp -a "$SRC/tms-backend/app_version.py" tms-backend/
cp -a "$SRC/tms-backend/main.py" tms-backend/
cp -a "$SRC/tms-backend/backend_launcher.py" tms-backend/
cp -a "$SRC/tms-backend/requirements.txt" tms-backend/

rm -rf tms-frontend/src tms-frontend/dist
rm -f \
  tms-frontend/index.html \
  tms-frontend/package.json \
  tms-frontend/package-lock.json \
  tms-frontend/tsconfig.json \
  tms-frontend/tsconfig.node.json \
  tms-frontend/vite.config.ts
cp -a "$SRC/tms-frontend/src" tms-frontend/
cp -a "$SRC/tms-frontend/dist" tms-frontend/
cp -a "$SRC/tms-frontend/index.html" tms-frontend/
cp -a "$SRC/tms-frontend/package.json" tms-frontend/
cp -a "$SRC/tms-frontend/package-lock.json" tms-frontend/
cp -a "$SRC/tms-frontend/tsconfig.json" tms-frontend/
cp -a "$SRC/tms-frontend/tsconfig.node.json" tms-frontend/
cp -a "$SRC/tms-frontend/vite.config.ts" tms-frontend/
rm -f app-version.json
cp -a "$SRC/app-version.json" ./

BUILD_ARGS=()
if [ "${TOS_DOCKER_NO_CACHE:-0}" = "1" ]; then
  echo "Building Docker images without cache because TOS_DOCKER_NO_CACHE=1"
  BUILD_ARGS+=(--no-cache)
else
  echo "Building Docker images with Docker layer cache"
fi

sudo docker compose -f docker-compose.tos.yml build "${BUILD_ARGS[@]}" tos-backend tos-frontend
BACKEND_IMAGE_REFERENCE=""
if ! read_single_nonempty_command_line \
  BACKEND_IMAGE_REFERENCE \
  sudo docker compose -f docker-compose.tos.yml config --images tos-backend; then
  fail_persistence_verification
fi
BACKEND_EXPECTED_IMAGE_ID=""
if ! read_single_nonempty_command_line \
  BACKEND_EXPECTED_IMAGE_ID \
  sudo docker image inspect --format '{{.Id}}' "$BACKEND_IMAGE_REFERENCE"; then
  fail_persistence_verification
fi
if ! [[ "$BACKEND_EXPECTED_IMAGE_ID" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  fail_persistence_verification
fi
sudo docker compose -f docker-compose.tos.yml up -d tos-backend tos-frontend
BACKEND_CONTAINER_ID=""
if ! read_single_nonempty_command_line \
  BACKEND_CONTAINER_ID \
  sudo docker compose -f docker-compose.tos.yml ps -q tos-backend; then
  fail_persistence_verification
fi
if ! [[ "$BACKEND_CONTAINER_ID" =~ ^[0-9a-f]{64}$ ]]; then
  fail_persistence_verification
fi
if ! sudo docker inspect "$BACKEND_CONTAINER_ID" 2>/dev/null \
  | python3 "$SRC/deploy/validate-backend-persistence.py" \
    --input-kind inspect \
    "${PERSISTENCE_VALIDATOR_ARGS[@]}" \
    --expected-image-id "$BACKEND_EXPECTED_IMAGE_ID" >/dev/null 2>&1; then
  if ! quarantine_backend_container "$BACKEND_CONTAINER_ID"; then
    fail_persistence_verification
  fi
  fail_persistence_verification
fi
sudo docker compose -f docker-compose.tos.yml ps

wait_for_command "backend API" curl -fsS http://127.0.0.1:18000/
wait_for_command "frontend static site" curl -fsSI http://127.0.0.1:18080/

load_release_update_write_token() {
  if [ -n "${TOS_RELEASE_UPDATE_WRITE_TOKEN:-}" ]; then
    return 0
  fi

  local container_token=""
  if container_token="$(sudo docker exec tos-backend printenv TOS_RELEASE_UPDATE_WRITE_TOKEN 2>/dev/null)"; then
    TOS_RELEASE_UPDATE_WRITE_TOKEN="$container_token"
  fi
}

load_release_update_write_token

sync_release_update_record() {
  if ! command -v python3 >/dev/null 2>&1; then
    echo "Warning: python3 not found; skipped release update record sync" >&2
    return 0
  fi

  if [ -z "${TOS_RELEASE_UPDATE_WRITE_TOKEN:-}" ]; then
    echo "Warning: release update write token is not configured; skipped release update record sync" >&2
    return 0
  fi

  local payload
  if ! payload="$(python3 - "$MANIFEST" <<'PY'
import json
import sys

with open(sys.argv[1], "r", encoding="utf-8") as handle:
    manifest = json.load(handle)

record = manifest.get("releaseUpdateRecord")
if not isinstance(record, dict) or not record.get("recordKey"):
    raise SystemExit(2)

print(json.dumps(record, ensure_ascii=False))
PY
)"; then
    echo "Warning: failed to sync release update record" >&2
    return 0
  fi

  local curl_headers=(-H 'Content-Type: application/json')
  if [ -n "${TOS_RELEASE_UPDATE_WRITE_TOKEN:-}" ]; then
    curl_headers+=(-H "X-Release-Update-Token: ${TOS_RELEASE_UPDATE_WRITE_TOKEN}")
  fi

  if ! curl -fsS -X POST http://127.0.0.1:18000/api/release-updates "${curl_headers[@]}" --data-binary "$payload" >/dev/null; then
    echo "Warning: failed to sync release update record" >&2
  fi
}

sync_release_update_record

sync_release_announcement() {
  if ! command -v python3 >/dev/null 2>&1; then
    echo "Warning: python3 not found; skipped release announcement sync" >&2
    return 0
  fi

  if [ -z "${TOS_RELEASE_UPDATE_WRITE_TOKEN:-}" ]; then
    echo "Warning: release update write token is not configured; skipped release announcement sync" >&2
    return 0
  fi

  local payload
  if ! payload="$(python3 - "$MANIFEST" <<'PY'
import json
import sys

with open(sys.argv[1], "r", encoding="utf-8") as handle:
    manifest = json.load(handle)

announcement = manifest.get("releaseAnnouncement")
if not isinstance(announcement, dict) or not announcement.get("noticeId"):
    raise SystemExit(0)

print(json.dumps(announcement, ensure_ascii=False))
PY
)"; then
    echo "Warning: failed to sync release announcement" >&2
    return 0
  fi

  if [ -z "$payload" ]; then
    return 0
  fi

  local curl_headers=(-H 'Content-Type: application/json')
  if [ -n "${TOS_RELEASE_UPDATE_WRITE_TOKEN:-}" ]; then
    curl_headers+=(-H "X-Release-Update-Token: ${TOS_RELEASE_UPDATE_WRITE_TOKEN}")
  fi

  if ! curl -fsS -X POST http://127.0.0.1:18000/api/release-announcements "${curl_headers[@]}" --data-binary "$payload" >/dev/null; then
    echo "Warning: failed to sync release announcement" >&2
  fi
}

sync_release_announcement

if [ -n "${PKG:-}" ] && [ -f "$PKG" ]; then
  mv "$PKG" ".deploy_uploads/applied/"
fi

echo "Applied TOS server update $VERSION with deployId=$DEPLOY_ID"
