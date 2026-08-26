#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
DEFAULT_TEMPLATE_FILE="$SCRIPT_DIR/../../deploy/nginx/tos-active-upstreams.conf.example"
PACKAGED_TEMPLATE_FILE="$SCRIPT_DIR/nginx/tos-active-upstreams.conf.example"

APPLY=0
SITE_FILE=""
UPSTREAM_FILE="${TOS_GRACEFUL_UPSTREAM_FILE:-/etc/nginx/conf.d/tos-active-upstreams.conf}"
BACKUP_ROOT="${TOS_GRACEFUL_NGINX_BACKUP_ROOT:-/etc/nginx/tos-backups}"
TEMPLATE_FILE="${TOS_GRACEFUL_UPSTREAM_TEMPLATE:-$DEFAULT_TEMPLATE_FILE}"

SITE_CANDIDATE=""
UPSTREAM_CANDIDATE=""
SCRATCH_DIR=""
BACKUP_DIR=""
UPSTREAM_EXISTED=0
MUTATION_STARTED=0

usage() {
  cat <<'EOF'
Usage: configure-graceful-upstreams.sh [--apply] --site-file ABSOLUTE_PATH [--upstream-file ABSOLUTE_PATH]

Without --apply the script validates and previews the approved TOS origin rewrite only.
EOF
}

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

require_value() {
  local option="$1"
  local value="${2:-}"
  [ -n "$value" ] || fail "$option requires a value"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --apply)
      APPLY=1
      shift
      ;;
    --site-file)
      require_value "$1" "${2:-}"
      SITE_FILE="$2"
      shift 2
      ;;
    --upstream-file)
      require_value "$1" "${2:-}"
      UPSTREAM_FILE="$2"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      fail "unknown argument: $1"
      ;;
  esac
done

[ -n "$SITE_FILE" ] || fail "--site-file is required"

if [ ! -f "$TEMPLATE_FILE" ] && [ "$TEMPLATE_FILE" = "$DEFAULT_TEMPLATE_FILE" ] && [ -f "$PACKAGED_TEMPLATE_FILE" ]; then
  TEMPLATE_FILE="$PACKAGED_TEMPLATE_FILE"
fi

validate_paths() {
  python3 - "$SITE_FILE" "$UPSTREAM_FILE" "$BACKUP_ROOT" "$TEMPLATE_FILE" <<'PY'
import os
from pathlib import Path
import stat
import sys

site_file = Path(sys.argv[1])
upstream_file = Path(sys.argv[2])
backup_root = Path(sys.argv[3])
template_file = Path(sys.argv[4])


def require_absolute(path: Path, label: str) -> None:
    if not path.is_absolute():
        raise SystemExit(f"{label} must be an absolute path")


def reject_symlink_components(path: Path, label: str) -> None:
    cursor = path
    while True:
        try:
            mode = os.lstat(cursor).st_mode
        except FileNotFoundError:
            pass
        else:
            if stat.S_ISLNK(mode):
                raise SystemExit(f"{label} must not contain symlinks")
        if cursor.parent == cursor:
            return
        cursor = cursor.parent


for candidate, label in (
    (site_file, "site file"),
    (upstream_file, "upstream file"),
    (backup_root, "backup root"),
    (template_file, "upstream template"),
):
    require_absolute(candidate, label)
    reject_symlink_components(candidate, label)

if site_file == upstream_file:
    raise SystemExit("site file and upstream file must be different")
if not site_file.is_file():
    raise SystemExit("site file must be an existing regular file")
if upstream_file.exists() and not upstream_file.is_file():
    raise SystemExit("upstream file must be a regular file when it exists")
if not site_file.parent.is_dir() or not upstream_file.parent.is_dir():
    raise SystemExit("site and upstream parent directories must exist")
if not template_file.is_file():
    raise SystemExit("upstream template is missing")
PY
}

rewrite_site() {
  local source_file="$1"
  local destination_file="$2"
  python3 - "$source_file" "$destination_file" <<'PY'
from pathlib import Path
import sys

source = Path(sys.argv[1]).read_text(encoding="utf-8")
backend_count = source.count("http://127.0.0.1:18000")
frontend_count = source.count("http://127.0.0.1:18080")
identity_count = source.count("http://127.0.0.1:18089")
backend_active_count = source.count("http://tos_backend_active")
frontend_active_count = source.count("http://tos_frontend_active")
identity_active_count = source.count("http://tos-identity-active")
legacy_identity_active_count = source.count("http://tos_identity_active")
if (
    backend_count + backend_active_count < 1
    or frontend_count + frontend_active_count < 1
    or identity_count + identity_active_count + legacy_identity_active_count < 1
):
    raise SystemExit("missing approved TOS upstream origins")
rewritten = source.replace("http://127.0.0.1:18000", "http://tos_backend_active")
rewritten = rewritten.replace("http://127.0.0.1:18080", "http://tos_frontend_active")
rewritten = rewritten.replace("http://127.0.0.1:18089", "http://tos-identity-active")
rewritten = rewritten.replace("http://tos_identity_active", "http://tos-identity-active")
if any(origin in rewritten for origin in (
    "http://127.0.0.1:18000",
    "http://127.0.0.1:18080",
    "http://127.0.0.1:18089",
    "http://tos_identity_active",
)):
    raise SystemExit("legacy TOS upstream origin remains")
Path(sys.argv[2]).write_text(rewritten, encoding="utf-8", newline="\n")
print(
    f"backend_matches={backend_count + backend_active_count} "
    f"frontend_matches={frontend_count + frontend_active_count} "
    f"identity_matches={identity_count + identity_active_count + legacy_identity_active_count} "
    f"migrated={backend_count + frontend_count + identity_count + legacy_identity_active_count}"
)
PY
}

cleanup_candidates() {
  if [ -n "$SITE_CANDIDATE" ]; then
    rm -f -- "$SITE_CANDIDATE" || true
  fi
  if [ -n "$UPSTREAM_CANDIDATE" ]; then
    rm -f -- "$UPSTREAM_CANDIDATE" || true
  fi
  if [ -n "$SCRATCH_DIR" ]; then
    rm -rf -- "$SCRATCH_DIR" || true
  fi
}

restore_previous_config() {
  set +e
  printf 'Nginx validation failed; restoring the previous TOS configuration.\n' >&2

  local restore_site="${SITE_FILE}.tos-restore.$$"
  sudo install -m 0644 "$BACKUP_DIR/site.conf" "$restore_site"
  sudo mv -f -- "$restore_site" "$SITE_FILE"

  if [ "$UPSTREAM_EXISTED" = "1" ]; then
    local restore_upstream="${UPSTREAM_FILE}.tos-restore.$$"
    sudo install -m 0644 "$BACKUP_DIR/upstream.conf" "$restore_upstream"
    sudo mv -f -- "$restore_upstream" "$UPSTREAM_FILE"
  else
    sudo rm -f -- "$UPSTREAM_FILE"
  fi

  sudo nginx -t
  set -e
}

handle_error() {
  local status=$?
  trap - ERR
  if [ "$MUTATION_STARTED" = "1" ]; then
    restore_previous_config
  fi
  cleanup_candidates
  exit "$status"
}

trap handle_error ERR
trap cleanup_candidates EXIT

validate_paths

if [ "$APPLY" = "0" ]; then
  SCRATCH_DIR="$(mktemp -d)"
  SITE_CANDIDATE="$SCRATCH_DIR/site.conf"
  UPSTREAM_CANDIDATE="$SCRATCH_DIR/upstreams.conf"
  MATCH_REPORT="$(rewrite_site "$SITE_FILE" "$SITE_CANDIDATE")"
  install -m 0644 "$TEMPLATE_FILE" "$UPSTREAM_CANDIDATE"
  printf '[dry-run] validated TOS Nginx rewrite: %s\n' "$MATCH_REPORT"
  printf '[dry-run] no files changed; rerun with --apply after reviewing the paths.\n'
  exit 0
fi

SITE_CANDIDATE="$(mktemp "${SITE_FILE}.tos-candidate.XXXXXX")"
UPSTREAM_CANDIDATE="$(mktemp "${UPSTREAM_FILE}.tos-candidate.XXXXXX")"
MATCH_REPORT="$(rewrite_site "$SITE_FILE" "$SITE_CANDIDATE")"
install -m 0644 "$TEMPLATE_FILE" "$UPSTREAM_CANDIDATE"

BACKUP_DIR="$BACKUP_ROOT/$(date -u +%Y%m%dT%H%M%SZ)-$$"
sudo mkdir -p -m 0700 "$BACKUP_DIR"
sudo install -m 0600 "$SITE_FILE" "$BACKUP_DIR/site.conf"
if [ -e "$UPSTREAM_FILE" ]; then
  UPSTREAM_EXISTED=1
  sudo install -m 0600 "$UPSTREAM_FILE" "$BACKUP_DIR/upstream.conf"
fi

MUTATION_STARTED=1
sudo mv -f -- "$SITE_CANDIDATE" "$SITE_FILE"
SITE_CANDIDATE=""
sudo mv -f -- "$UPSTREAM_CANDIDATE" "$UPSTREAM_FILE"
UPSTREAM_CANDIDATE=""
sudo nginx -t
sudo systemctl reload nginx
MUTATION_STARTED=0

printf 'Applied TOS graceful upstream configuration: %s\n' "$MATCH_REPORT"
printf 'Backup retained at %s\n' "$BACKUP_DIR"
