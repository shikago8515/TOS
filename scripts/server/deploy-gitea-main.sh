#!/usr/bin/env bash
set -euo pipefail

REMOTE_URL="${TOS_GITEA_REMOTE_URL:-http://172.16.48.208:3001/luenthai-ai/TOS.git}"
REMOTE_NAME="${TOS_REMOTE_NAME:-origin}"
BRANCH="${TOS_DEPLOY_BRANCH:-main}"
SOURCE_DIR="${TOS_SOURCE_DIR:-$HOME/TOS-source}"
DEPLOY_ROOT="${TOS_DEPLOY_ROOT:-$HOME/TOS}"
DEPLOY_ID="${TOS_DEPLOY_ID:-$(date +%Y%m%d%H%M%S)}"
GRACEFUL_DEPLOY_ENABLED="${TOS_GRACEFUL_DEPLOY_ENABLED:-0}"

case "$GRACEFUL_DEPLOY_ENABLED" in
  0|1) ;;
  *) echo "TOS_GRACEFUL_DEPLOY_ENABLED must be exactly 0 or 1" >&2; exit 1 ;;
esac

log() {
  printf '\n[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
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

    log "Waiting for $label ($attempt/$attempts)"
    sleep "$delay"
    attempt=$((attempt + 1))
  done
}

run_server_package_tests() {
  local -a unset_args=()
  local variable_name

  # 发布参数属于被测脚本的外部输入；测试夹具必须在干净环境中自行声明输入，
  # 否则实际部署使用的 overlay、端口或灰度开关会污染测试结果。
  while IFS='=' read -r variable_name _; do
    if [[ "$variable_name" == TOS_* ]]; then
      unset_args+=(-u "$variable_name")
    fi
  done < <(env)

  env "${unset_args[@]}" npm run test:server-package
}

require_command git
require_command npm
require_command tar
require_command sudo
require_command curl

for required_public_url in \
  TOS_PORTAL_PUBLIC_URL \
  TOS_IDENTITY_PUBLIC_BASE_URL \
  TOS_CLOUDREVE_PUBLIC_BASE_URL; do
  if [ -z "${!required_public_url:-}" ]; then
    echo "Missing required non-sensitive deployment URL: $required_public_url" >&2
    exit 1
  fi
done

if [ -d "$DEPLOY_ROOT/.git" ]; then
  echo "Refusing to deploy: DEPLOY_ROOT must stay a deployment directory, not a Git repository: $DEPLOY_ROOT" >&2
  exit 1
fi

if [ ! -f "$DEPLOY_ROOT/docker-compose.tos.yml" ]; then
  echo "Missing deployment compose file: $DEPLOY_ROOT/docker-compose.tos.yml" >&2
  exit 1
fi

if [ ! -d "$SOURCE_DIR/.git" ]; then
  if [ -e "$SOURCE_DIR" ] && [ "$(find "$SOURCE_DIR" -mindepth 1 -maxdepth 1 | wc -l)" -gt 0 ]; then
    echo "Source directory exists but is not a Git repository: $SOURCE_DIR" >&2
    exit 1
  fi

  log "Cloning $REMOTE_URL#$BRANCH into $SOURCE_DIR"
  mkdir -p "$(dirname "$SOURCE_DIR")"
  git clone --branch "$BRANCH" "$REMOTE_URL" "$SOURCE_DIR"
fi

cd "$SOURCE_DIR"

log "Syncing source checkout from $REMOTE_NAME/$BRANCH"
if git remote get-url "$REMOTE_NAME" >/dev/null 2>&1; then
  git remote set-url "$REMOTE_NAME" "$REMOTE_URL"
else
  git remote add "$REMOTE_NAME" "$REMOTE_URL"
fi

git checkout "$BRANCH"

SOURCE_STATUS="$(git status --short)"
if [ -n "$SOURCE_STATUS" ]; then
  echo "Refusing to deploy: source checkout must be clean before git pull --ff-only: $SOURCE_DIR" >&2
  git status --short >&2
  exit 1
fi

git pull --ff-only "$REMOTE_NAME" "$BRANCH"

if [ "${TOS_SKIP_INSTALL:-0}" != "1" ]; then
  log "Installing repository dependencies"
  npm run ci:install
else
  log "Skipping dependency install because TOS_SKIP_INSTALL=1"
fi

log "Running deployment package checks"
run_server_package_tests
npm run server:package:dry-run

if [ "${TOS_RUN_DEPLOY_TESTS:-0}" = "1" ]; then
  log "Running extended deploy tests because TOS_RUN_DEPLOY_TESTS=1"
  npm --prefix tms-frontend run typecheck
  npm --prefix tms-frontend run test
  (
    cd tms-backend
    ${PYTHON:-python3} -m unittest discover tests/ -v
  )
else
  log "Skipping extended deploy tests because TOS_RUN_DEPLOY_TESTS!=1"
fi

log "Creating standard server update package"
npm run server:package

ARCHIVE_PATH="$(ls -t "$SOURCE_DIR"/release/server/tos-server-update-*.tar.gz | head -n 1)"
PACKAGE_NAME="$(basename "$ARCHIVE_PATH")"
TARGET_PKG="$DEPLOY_ROOT/.deploy_uploads/$PACKAGE_NAME"

log "Copying $PACKAGE_NAME to deployment uploads"
mkdir -p "$DEPLOY_ROOT/.deploy_uploads"
cp -f "$ARCHIVE_PATH" "$TARGET_PKG"

cd "$DEPLOY_ROOT"
WORK="$DEPLOY_ROOT/.deploy_uploads/work/$DEPLOY_ID"

log "Applying server update with deployId=$DEPLOY_ID"
rm -rf "$WORK"
mkdir -p "$WORK"
tar -xzf "$TARGET_PKG" -C "$WORK"

PKG="$TARGET_PKG" \
DEPLOY_ID="$DEPLOY_ID" \
TOS_ROOT="$DEPLOY_ROOT" \
TOS_GRACEFUL_DEPLOY_ENABLED="$GRACEFUL_DEPLOY_ENABLED" \
bash "$WORK/deploy/apply-server-update.sh"

log "Verifying deployed services"
sudo docker compose -f docker-compose.tos.yml ps
wait_for_command "backend API" curl -fsS http://127.0.0.1:18000/
wait_for_command "frontend static site" curl -fsSI http://127.0.0.1:18080/

log "Deployed $PACKAGE_NAME from $REMOTE_NAME/$BRANCH"
