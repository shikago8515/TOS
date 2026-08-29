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
VALIDATE_BACKEND_PERSISTENCE="${TOS_BACKEND_VALIDATE_PERSISTENCE:-0}"
VALIDATE_SHARED_UPLOADS="${TOS_BACKEND_VALIDATE_SHARED_UPLOADS:-1}"
IDENTITY_LOCAL_READINESS_URL="${TOS_IDENTITY_LOCAL_READINESS_URL:-http://127.0.0.1:18088/actuator/health/readiness}"
ALLOW_SAME_ORIGIN_CLOUDREVE="${TOS_ALLOW_SAME_ORIGIN_CLOUDREVE:-0}"
ALLOW_INSECURE_HTTP="${TOS_ALLOW_INSECURE_HTTP:-0}"
USE_PREBUILT_IDENTITY_JAR="${TOS_USE_PREBUILT_IDENTITY_JAR:-0}"
IDENTITY_RUNTIME_BASE="${TOS_IDENTITY_RUNTIME_BASE:-eclipse-temurin:21-jre-alpine}"
ENABLE_FASTAPI_IDENTITY="${TOS_ENABLE_FASTAPI_IDENTITY:-0}"
ENABLE_IDENTITY_MINIO_SHARED="${TOS_ENABLE_IDENTITY_MINIO_SHARED:-0}"
GRACEFUL_DEPLOY_ENABLED="${TOS_GRACEFUL_DEPLOY_ENABLED:-0}"
PRESERVE_RUN_OBSERVER="${TOS_PRESERVE_RUN_OBSERVER:-0}"
VALIDATE_CANDIDATES_BEFORE_SWITCH="${TOS_VALIDATE_CANDIDATES_BEFORE_SWITCH:-0}"
PUBLIC_PROBE_ORIGIN="${TOS_PUBLIC_PROBE_ORIGIN:-}"
PORTAL_PROBE_URL=""
BACKEND_INSTALLER_PROBE_URL=""
IDENTITY_PROBE_BASE_URL=""
CLOUDREVE_PROBE_BASE_URL=""
PUBLIC_CURL_PROTOCOL="=https"
PERSISTENCE_PREFLIGHT_ERROR="Backend data persistence preflight failed."
PERSISTENCE_VERIFICATION_ERROR="Backend data persistence verification failed."
FRONTEND_DIST_FILE_COUNT=""
VALIDATION_CANDIDATE_NAMES=()
VALIDATION_CANDIDATE_IDS=()
VALIDATED_BACKEND_IMAGE_ID=""
VALIDATED_FRONTEND_IMAGE_ID=""
VALIDATED_IDENTITY_IMAGE_ID=""
PRESERVED_RUN_OBSERVER_CONTAINER_ID=""
PRESERVED_RUN_OBSERVER_IMAGE_ID=""

case "$GRACEFUL_DEPLOY_ENABLED" in
  0|1) ;;
  *) echo "TOS_GRACEFUL_DEPLOY_ENABLED must be exactly 0 or 1" >&2; exit 1 ;;
esac
case "$PRESERVE_RUN_OBSERVER" in
  0|1) ;;
  *) echo "TOS_PRESERVE_RUN_OBSERVER must be exactly 0 or 1" >&2; exit 1 ;;
esac
case "$VALIDATE_CANDIDATES_BEFORE_SWITCH" in
  0|1) ;;
  *) echo "TOS_VALIDATE_CANDIDATES_BEFORE_SWITCH must be exactly 0 or 1" >&2; exit 1 ;;
esac

initialize_public_probe_dir() {
  PUBLIC_PROBE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/tos-public-probe.XXXXXX")"
  trap cleanup_public_probe_dir EXIT
}

cleanup_public_probe_dir() {
  cleanup_validation_candidates_best_effort || true
  if [ -z "${PUBLIC_PROBE_DIR:-}" ] || [ ! -d "$PUBLIC_PROBE_DIR" ]; then
    return 0
  fi
  rm -f -- \
    "$PUBLIC_PROBE_DIR/tos-portal.body" \
    "$PUBLIC_PROBE_DIR/tos-portal.headers" \
    "$PUBLIC_PROBE_DIR/backend-installer-versions.body" \
    "$PUBLIC_PROBE_DIR/backend-installer-versions.headers" \
    "$PUBLIC_PROBE_DIR/identity-readiness.body" \
    "$PUBLIC_PROBE_DIR/identity-capabilities.body" \
    "$PUBLIC_PROBE_DIR/identity-capabilities.headers" \
    "$PUBLIC_PROBE_DIR/identity-login-write.body" \
    "$PUBLIC_PROBE_DIR/identity-login-write.headers" \
    "$PUBLIC_PROBE_DIR/cloudreve-ping.body" \
    "$PUBLIC_PROBE_DIR/cloudreve-ping.headers"
  rmdir -- "$PUBLIC_PROBE_DIR" 2>/dev/null || true
}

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

  if ! output_file="$(mktemp "${TMPDIR:-/tmp}/tos-command-output.XXXXXX" 2>/dev/null)"; then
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

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

validate_prebuilt_frontend_dist() {
  local checksum_output="${1:-}"
  python3 - "$MANIFEST" "$SRC/tms-frontend/dist" "$checksum_output" <<'PY'
import hashlib
import json
import os
import re
import sys
from pathlib import Path


manifest_path = Path(sys.argv[1])
dist_root = Path(sys.argv[2])
checksum_output = Path(sys.argv[3]) if sys.argv[3] else None
sha256_pattern = re.compile(r"[0-9a-f]{64}")

with manifest_path.open("r", encoding="utf-8") as handle:
    manifest = json.load(handle)

contract = manifest.get("frontendDist")
if not isinstance(contract, dict) or contract.get("algorithm") != "sha256":
    raise SystemExit("manifest is missing the SHA-256 frontend dist contract")

declared_files = contract.get("files")
declared_count = contract.get("fileCount")
declared_tree_hash = contract.get("treeSha256")
if (
    not isinstance(declared_files, list)
    or isinstance(declared_count, bool)
    or not isinstance(declared_count, int)
    or declared_count <= 0
    or declared_count != len(declared_files)
    or not isinstance(declared_tree_hash, str)
    or not sha256_pattern.fullmatch(declared_tree_hash)
):
    raise SystemExit("manifest contains an invalid frontend dist contract")

normalized_entries = []
for entry in declared_files:
    if not isinstance(entry, dict):
        raise SystemExit("frontend dist manifest entry must be an object")
    relative_path = entry.get("path")
    digest = entry.get("sha256")
    if (
        not isinstance(relative_path, str)
        or not relative_path
        or relative_path.startswith("/")
        or "\\" in relative_path
        or any(character in relative_path for character in "\r\n\t\0")
        or any(
            not component
            or component in {".", ".."}
            or component != component.strip()
            for component in relative_path.split("/")
        )
        or not isinstance(digest, str)
        or not sha256_pattern.fullmatch(digest)
    ):
        raise SystemExit("frontend dist manifest entry is unsafe or invalid")
    normalized_entries.append((relative_path, digest))

if normalized_entries != sorted(normalized_entries) or len(set(normalized_entries)) != len(normalized_entries):
    raise SystemExit("frontend dist manifest entries must be unique and sorted")
if not any(relative_path == "index.html" for relative_path, _ in normalized_entries):
    raise SystemExit("frontend dist manifest does not contain index.html")
if not dist_root.is_dir() or dist_root.is_symlink():
    raise SystemExit("packaged frontend dist is missing or is a symbolic link")

actual_paths = []
for current_root, directory_names, file_names in os.walk(dist_root, followlinks=False):
    current_path = Path(current_root)
    for directory_name in directory_names:
        if (current_path / directory_name).is_symlink():
            raise SystemExit("packaged frontend dist contains a symbolic-link directory")
    for file_name in file_names:
        file_path = current_path / file_name
        if file_path.is_symlink() or not file_path.is_file():
            raise SystemExit("packaged frontend dist contains an unsupported entry")
        actual_paths.append(file_path.relative_to(dist_root).as_posix())

actual_paths.sort()
declared_paths = [relative_path for relative_path, _ in normalized_entries]
if actual_paths != declared_paths:
    raise SystemExit("packaged frontend dist file set does not match the manifest")

tree_hash = hashlib.sha256()
checksum_lines = []
for relative_path, declared_digest in normalized_entries:
    file_hash = hashlib.sha256()
    with (dist_root / relative_path).open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            file_hash.update(block)
    actual_digest = file_hash.hexdigest()
    if actual_digest != declared_digest:
        raise SystemExit(f"packaged frontend dist hash mismatch: {relative_path}")
    tree_hash.update(relative_path.encode("utf-8"))
    tree_hash.update(b"\0")
    tree_hash.update(actual_digest.encode("ascii"))
    tree_hash.update(b"\n")
    checksum_lines.append(f"{actual_digest}  {relative_path}\n")

if tree_hash.hexdigest() != declared_tree_hash:
    raise SystemExit("packaged frontend dist tree hash does not match the manifest")
if checksum_output is not None:
    checksum_output.write_text("".join(checksum_lines), encoding="utf-8", newline="\n")

print(len(normalized_entries), end="")
PY
}

validate_public_url_contract() {
  case "$ALLOW_SAME_ORIGIN_CLOUDREVE" in
    0|1) ;;
    *) echo "TOS_ALLOW_SAME_ORIGIN_CLOUDREVE must be 0 or 1" >&2; return 1 ;;
  esac
  case "$ALLOW_INSECURE_HTTP" in
    0|1) ;;
    *) echo "TOS_ALLOW_INSECURE_HTTP must be 0 or 1" >&2; return 1 ;;
  esac

  for variable_name in \
    TOS_PORTAL_PUBLIC_URL \
    TOS_IDENTITY_PUBLIC_BASE_URL \
    TOS_CLOUDREVE_PUBLIC_BASE_URL; do
    if [ -z "${!variable_name:-}" ]; then
      echo "Missing required non-sensitive deployment URL: $variable_name" >&2
      return 1
    fi
  done

  python3 - \
    "$TOS_PORTAL_PUBLIC_URL" \
    "$TOS_IDENTITY_PUBLIC_BASE_URL" \
    "$TOS_CLOUDREVE_PUBLIC_BASE_URL" \
    "$ALLOW_SAME_ORIGIN_CLOUDREVE" \
    "$ALLOW_INSECURE_HTTP" <<'PY'
import sys
from urllib.parse import urlsplit


allow_same_origin = sys.argv[4] == "1"
allow_insecure_http = sys.argv[5] == "1"
required_scheme = "http" if allow_insecure_http else "https"


def parse_public_base(name, value):
    if value != value.strip() or any(ord(character) < 32 for character in value):
        raise SystemExit(f"{name} contains whitespace or control characters")

    parsed = urlsplit(value)
    if parsed.scheme.lower() != required_scheme:
        raise SystemExit(f"{name} must use {required_scheme}://")
    if not parsed.hostname:
        raise SystemExit(f"{name} must include a hostname")
    if parsed.username is not None or parsed.password is not None:
        raise SystemExit(f"{name} must not contain credentials")
    if parsed.query or parsed.fragment:
        raise SystemExit(f"{name} must not contain a query string or fragment")

    try:
        parsed.port
        hostname = parsed.hostname.rstrip(".").encode("idna").decode("ascii").lower()
    except (UnicodeError, ValueError) as error:
        raise SystemExit(f"{name} is not a valid public URL: {error}") from error

    if not hostname:
        raise SystemExit(f"{name} must include a valid hostname")
    port = parsed.port or (443 if required_scheme == "https" else 80)
    return (required_scheme, hostname, port), parsed.path


portal_origin, portal_path = parse_public_base("TOS_PORTAL_PUBLIC_URL", sys.argv[1])
identity_origin, identity_path = parse_public_base("TOS_IDENTITY_PUBLIC_BASE_URL", sys.argv[2])
cloudreve_origin, cloudreve_path = parse_public_base("TOS_CLOUDREVE_PUBLIC_BASE_URL", sys.argv[3])

if allow_same_origin:
    if not (portal_origin == identity_origin == cloudreve_origin):
        raise SystemExit("same-origin Cloudreve mode requires all three URLs to use one origin")
    if not (portal_path == "/tos" or portal_path.startswith("/tos/")):
        raise SystemExit("same-origin TOS portal must be deployed below /tos/")
    if not (identity_path == "/tos/identity-api" or identity_path.startswith("/tos/identity-api/")):
        raise SystemExit("same-origin identity API must be deployed below /tos/identity-api")
    if not (cloudreve_path == "/tos/cloudreve" or cloudreve_path.startswith("/tos/cloudreve/")):
        raise SystemExit("same-origin Cloudreve must be deployed below /tos/cloudreve/")
elif cloudreve_origin[1] in {portal_origin[1], identity_origin[1]}:
    raise SystemExit(
        "TOS_CLOUDREVE_PUBLIC_BASE_URL must use a distinct hostname unless "
        "TOS_ALLOW_SAME_ORIGIN_CLOUDREVE=1"
    )
PY

  mapfile -t PUBLIC_PROBE_URLS < <(
    python3 - \
      "$TOS_PORTAL_PUBLIC_URL" \
      "$TOS_IDENTITY_PUBLIC_BASE_URL" \
      "$TOS_CLOUDREVE_PUBLIC_BASE_URL" \
      "$PUBLIC_PROBE_ORIGIN" <<'PY'
import ipaddress
import sys
from urllib.parse import urlsplit, urlunsplit

public_urls = sys.argv[1:4]
probe_origin = sys.argv[4]
if not probe_origin:
    print("\n".join(public_urls))
    raise SystemExit(0)

parsed_probe = urlsplit(probe_origin)
if (
    probe_origin != probe_origin.strip()
    or parsed_probe.scheme not in {"http", "https"}
    or not parsed_probe.hostname
    or parsed_probe.username is not None
    or parsed_probe.password is not None
    or parsed_probe.path not in {"", "/"}
    or parsed_probe.query
    or parsed_probe.fragment
):
    raise SystemExit("TOS_PUBLIC_PROBE_ORIGIN must be an origin without credentials or a path")

try:
    address = ipaddress.ip_address(parsed_probe.hostname)
    parsed_probe.port
except (ValueError, UnicodeError) as error:
    raise SystemExit(f"TOS_PUBLIC_PROBE_ORIGIN is invalid: {error}") from error
if not (address.is_private or address.is_loopback):
    raise SystemExit("TOS_PUBLIC_PROBE_ORIGIN must use a private or loopback IP address")

for public_url in public_urls:
    parsed_public = urlsplit(public_url)
    if parsed_public.scheme != parsed_probe.scheme:
        raise SystemExit("TOS_PUBLIC_PROBE_ORIGIN must use the public URL scheme")
    print(urlunsplit((
        parsed_probe.scheme,
        parsed_probe.netloc,
        parsed_public.path,
        parsed_public.query,
        parsed_public.fragment,
    )))
PY
  )
  if [ "${#PUBLIC_PROBE_URLS[@]}" -ne 3 ]; then
    echo "Failed to derive internal deployment probe URLs" >&2
    return 1
  fi
  PORTAL_PROBE_URL="${PUBLIC_PROBE_URLS[0]}"
  BACKEND_INSTALLER_PROBE_URL="$(python3 - "$PORTAL_PROBE_URL" <<'PY'
from urllib.parse import urlsplit, urlunsplit
import sys

parsed = urlsplit(sys.argv[1])
print(urlunsplit((
    parsed.scheme,
    parsed.netloc,
    "/tos/desktop-api/api/system/config/installer-versions",
    "",
    "",
)))
PY
)"
  IDENTITY_PROBE_BASE_URL="${PUBLIC_PROBE_URLS[1]}"
  CLOUDREVE_PROBE_BASE_URL="${PUBLIC_PROBE_URLS[2]}"

  if [ "$ALLOW_INSECURE_HTTP" = "1" ]; then
    PUBLIC_CURL_PROTOCOL="=http"
  else
    PUBLIC_CURL_PROTOCOL="=https"
  fi
}

validate_local_identity_readiness_url() {
  python3 - "$IDENTITY_LOCAL_READINESS_URL" <<'PY'
import sys
from urllib.parse import urlsplit

value = sys.argv[1]
parsed = urlsplit(value)
if (
    value != value.strip()
    or parsed.scheme != "http"
    or parsed.hostname != "127.0.0.1"
    or parsed.username is not None
    or parsed.password is not None
    or parsed.path != "/actuator/health/readiness"
    or parsed.query
    or parsed.fragment
):
    raise SystemExit(
        "TOS_IDENTITY_LOCAL_READINESS_URL must be an exact loopback HTTP readiness URL"
    )
try:
    port = parsed.port
except ValueError as error:
    raise SystemExit(f"TOS_IDENTITY_LOCAL_READINESS_URL has an invalid port: {error}") from error
if port is None or not 1 <= port <= 65535:
    raise SystemExit("TOS_IDENTITY_LOCAL_READINESS_URL must include a valid port")
PY
}

probe_public_200_without_authelia() {
  local label="$1"
  local url="$2"
  local artifact_name="$3"
  local response_body="$PUBLIC_PROBE_DIR/$artifact_name.body"
  local response_headers="$PUBLIC_PROBE_DIR/$artifact_name.headers"
  local status

  local -a transport_args=(--proto "$PUBLIC_CURL_PROTOCOL")
  if [ "$PUBLIC_CURL_PROTOCOL" = "=https" ]; then
    transport_args+=(--tlsv1.2)
  fi

  if ! status="$(curl \
    --silent \
    --show-error \
    "${transport_args[@]}" \
    --max-redirs 0 \
    --connect-timeout 10 \
    --max-time 20 \
    --max-filesize 1048576 \
    --output "$response_body" \
    --dump-header "$response_headers" \
    --write-out '%{http_code}' \
    "$url")"; then
    echo "$label public probe could not complete" >&2
    return 1
  fi

  if [ "$status" != "200" ]; then
    echo "$label public probe returned HTTP $status; redirects and authentication gateways are not accepted" >&2
    return 1
  fi

  if grep -Eiq 'authelia' "$response_headers" "$response_body"; then
    echo "$label public probe exposed an Authelia response" >&2
    return 1
  fi
}

verify_public_tos_portal() {
  probe_public_200_without_authelia \
    "TOS portal" \
    "$PORTAL_PROBE_URL" \
    "tos-portal" \
    && python3 - "$PUBLIC_PROBE_DIR/tos-portal.body" <<'PY'
import re
import sys

with open(sys.argv[1], "r", encoding="utf-8") as handle:
    html = handle.read()

has_app_mount = re.search(r"\bid\s*=\s*['\"]app['\"]", html, flags=re.IGNORECASE)
has_tos_title = re.search(r"<title[^>]*>\s*TOS\s*</title>", html, flags=re.IGNORECASE)
if not has_app_mount or not has_tos_title:
    raise SystemExit("public portal did not return the TOS application shell")
PY
}

verify_public_backend_installer_versions() {
  probe_public_200_without_authelia \
    "backend installer versions" \
    "$BACKEND_INSTALLER_PROBE_URL" \
    "backend-installer-versions" \
    && python3 - \
      "$PUBLIC_PROBE_DIR/backend-installer-versions.headers" \
      "$PUBLIC_PROBE_DIR/backend-installer-versions.body" <<'PY'
import json
from pathlib import Path
import re
import sys

headers = Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace")
if not re.search(r"^content-type:\s*application/(?:[a-z0-9.+-]*\+)?json(?:\s*;|\s*$)", headers, re.I | re.M):
    raise SystemExit("backend installer versions did not return a JSON content type")
try:
    json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
except (OSError, UnicodeError, json.JSONDecodeError) as error:
    raise SystemExit("backend installer versions did not return valid JSON") from error
PY
}

verify_public_active_tos_routes() {
  wait_for_command "public TOS portal" verify_public_tos_portal \
    && wait_for_command "public backend installer versions" verify_public_backend_installer_versions \
    && wait_for_command "public identity capabilities" verify_public_identity_capabilities
}

verify_local_identity_readiness() {
  local response_body="$PUBLIC_PROBE_DIR/identity-readiness.body"
  curl -fsS \
    --connect-timeout 5 \
    --max-time 10 \
    --output "$response_body" \
    "$IDENTITY_LOCAL_READINESS_URL" \
    && python3 - "$response_body" <<'PY'
import json
import sys

with open(sys.argv[1], "r", encoding="utf-8") as handle:
    payload = json.load(handle)

if payload.get("status") != "UP":
    raise SystemExit("identity readiness did not report status=UP")
PY
}

verify_local_run_observer_readiness() {
  docker_compose exec -T "$RUN_OBSERVER_SERVICE" \
    python -c 'import json,urllib.request; payload=json.load(urllib.request.urlopen("http://127.0.0.1:8090/healthz", timeout=3)); raise SystemExit(0 if payload.get("ready") else 1)'
}

verify_public_identity_capabilities() {
  probe_public_200_without_authelia \
    "identity capabilities" \
    "${IDENTITY_PROBE_BASE_URL%/}/api/v1/auth/capabilities" \
    "identity-capabilities" \
    && python3 - "$PUBLIC_PROBE_DIR/identity-capabilities.body" <<'PY'
import json
import sys

with open(sys.argv[1], "r", encoding="utf-8") as handle:
    payload = json.load(handle)

for field in ("registrationEnabled", "passwordResetEnabled"):
    if not isinstance(payload.get(field), bool):
        raise SystemExit(f"identity capabilities is missing boolean field: {field}")
PY
}

verify_public_identity_write_routing() {
  local response_body="$PUBLIC_PROBE_DIR/identity-login-write.body"
  local response_headers="$PUBLIC_PROBE_DIR/identity-login-write.headers"
  local status
  local -a transport_args=(--proto "$PUBLIC_CURL_PROTOCOL")
  if [ "$PUBLIC_CURL_PROTOCOL" = "=https" ]; then
    transport_args+=(--tlsv1.2)
  fi

  if ! status="$(curl \
    --silent \
    --show-error \
    "${transport_args[@]}" \
    --max-redirs 0 \
    --connect-timeout 10 \
    --max-time 20 \
    --request POST \
    --header 'Accept: application/problem+json, application/json' \
    --header 'Content-Type: application/json' \
    --data '{}' \
    --output "$response_body" \
    --dump-header "$response_headers" \
    --write-out '%{http_code}' \
    "${IDENTITY_PROBE_BASE_URL%/}/api/v1/auth/login")"; then
    echo "identity login write-route probe could not complete" >&2
    return 1
  fi

  if [ "$status" != "403" ]; then
    echo "identity login write-route probe returned HTTP $status instead of Java CSRF 403" >&2
    return 1
  fi
  if grep -Eiq 'authelia|<html|405 Not Allowed' "$response_headers" "$response_body"; then
    echo "identity login write-route probe was handled by the wrong ingress" >&2
    return 1
  fi

  python3 - "$response_body" <<'PY'
import json
import sys

with open(sys.argv[1], "r", encoding="utf-8") as handle:
    payload = json.load(handle)

if payload.get("errorCode") != "CSRF_TOKEN_INVALID":
    raise SystemExit("identity login POST did not reach Java CSRF protection")
PY
}

verify_public_cloudreve_ping() {
  probe_public_200_without_authelia \
    "Cloudreve ping" \
    "${CLOUDREVE_PROBE_BASE_URL%/}/api/v4/site/ping" \
    "cloudreve-ping" \
    && python3 - "$PUBLIC_PROBE_DIR/cloudreve-ping.body" <<'PY'
import json
import sys

with open(sys.argv[1], "r", encoding="utf-8") as handle:
    payload = json.load(handle)

if payload.get("code") != 0 or not isinstance(payload.get("data"), str) or not payload["data"]:
    raise SystemExit("Cloudreve ping response does not match the Cloudreve v4 contract")
PY
}

case "$VALIDATE_BACKEND_PERSISTENCE" in
  0|1) ;;
  *) fail_persistence_preflight ;;
esac
if [ "$VALIDATE_BACKEND_PERSISTENCE" = "1" ]; then
  case "$VALIDATE_SHARED_UPLOADS" in
    0|1) ;;
    *) fail_persistence_preflight ;;
  esac
fi

test -f "$MANIFEST" || { echo "Missing manifest: $MANIFEST"; exit 1; }
if [ "$VALIDATE_BACKEND_PERSISTENCE" = "1" ]; then
  test -f "$SRC/deploy/validate-backend-persistence.py" || {
    fail_persistence_preflight
  }
fi
test -d "$SRC/tms-backend" || { echo "Missing backend source in package"; exit 1; }
test -d "$SRC/tms-identity-service" || { echo "Missing identity service source in package"; exit 1; }
case "$USE_PREBUILT_IDENTITY_JAR" in
  0) ;;
  1)
    test -f "$SRC/tms-identity-service/Dockerfile.prebuilt" || {
      echo "Missing prebuilt identity Dockerfile in package" >&2
      exit 1
    }
    test -f "$SRC/tms-identity-service/target/tms-identity-service-0.1.0-SNAPSHOT.jar" || {
      echo "Missing prebuilt identity JAR in package" >&2
      exit 1
    }
    test -f "$SRC/deploy/tos-identity/docker-compose.identity-prebuilt.yml" || {
      echo "Missing prebuilt identity Compose overlay in package" >&2
      exit 1
    }
    ;;
  *)
    echo "TOS_USE_PREBUILT_IDENTITY_JAR must be exactly 0 or 1" >&2
    exit 1
    ;;
esac
case "$ENABLE_FASTAPI_IDENTITY" in
  0) ;;
  1)
    test -f "$SRC/deploy/tos-identity/docker-compose.fastapi-identity.yml" || {
      echo "Missing FastAPI identity Compose overlay in package" >&2
      exit 1
    }
    test -f "$ROOT/private/tos-fastapi-identity.env" || {
      echo "Missing server-private FastAPI identity environment" >&2
      exit 1
    }
    test ! -L "$ROOT/private/tos-fastapi-identity.env" || {
      echo "FastAPI identity environment must not be a symlink" >&2
      exit 1
    }
    test "$(stat -c '%u:%g:%a' "$ROOT/private/tos-fastapi-identity.env")" = 0:0:600 || {
      echo "FastAPI identity environment must be owned by root:root with mode 600" >&2
      exit 1
    }
    ;;
  *)
    echo "TOS_ENABLE_FASTAPI_IDENTITY must be exactly 0 or 1" >&2
    exit 1
    ;;
esac
case "$ENABLE_IDENTITY_MINIO_SHARED" in
  0) ;;
  1)
    test -f "$SRC/deploy/tos-identity/docker-compose.identity-minio-shared.yml" || {
      echo "Missing identity MinIO shared-network Compose overlay" >&2
      exit 1
    }
    ;;
  *)
    echo "TOS_ENABLE_IDENTITY_MINIO_SHARED must be exactly 0 or 1" >&2
    exit 1
    ;;
esac
test -d "$SRC/run-observer" || { echo "Missing Run Observer source in package"; exit 1; }
test -f "$SRC/deploy/run-observer.compose.yml" || { echo "Missing Run Observer compose overlay in package"; exit 1; }
test -f "$SRC/deploy/run-observer.env.example" || { echo "Missing Run Observer environment contract in package"; exit 1; }
test -d "$SRC/tms-frontend" || { echo "Missing frontend source in package"; exit 1; }
test -f "$SRC/tms-frontend/dist/index.html" || { echo "Missing prebuilt frontend dist in package"; exit 1; }

VERSION="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$MANIFEST" | head -n 1)"
test -n "$VERSION" || { echo "Missing version in manifest"; exit 1; }

require_command curl
require_command docker
require_command grep
require_command mktemp
require_command python3
require_command sudo
require_command tar

if ! FRONTEND_DIST_FILE_COUNT="$(validate_prebuilt_frontend_dist)"; then
  echo "Prebuilt frontend dist failed manifest verification" >&2
  exit 1
fi
if ! [[ "$FRONTEND_DIST_FILE_COUNT" =~ ^[1-9][0-9]*$ ]]; then
  echo "Prebuilt frontend dist manifest returned an invalid file count" >&2
  exit 1
fi

test -f docker-compose.tos.yml || {
  echo "Missing deployment compose file: $ROOT/docker-compose.tos.yml" >&2
  exit 1
}

ACTIVE_COMPOSE_ARGS=(-f docker-compose.tos.yml)
IDENTITY_COMPOSE_FILE="${TOS_IDENTITY_COMPOSE_FILE:-}"
if [ -n "$IDENTITY_COMPOSE_FILE" ]; then
  if [[ "$IDENTITY_COMPOSE_FILE" = /* ]]; then
    echo "TOS_IDENTITY_COMPOSE_FILE must be relative to the deployment root" >&2
    exit 1
  fi
  IDENTITY_COMPOSE_FILE="$(python3 - "$ROOT" "$IDENTITY_COMPOSE_FILE" <<'PY'
from pathlib import Path
import sys

root = Path(sys.argv[1]).resolve()
candidate = (root / sys.argv[2]).resolve()
try:
    candidate.relative_to(root)
except ValueError as error:
    raise SystemExit("TOS_IDENTITY_COMPOSE_FILE escapes the deployment root") from error
print(candidate)
PY
)"
  if [ ! -f "$IDENTITY_COMPOSE_FILE" ]; then
    echo "Identity Compose overlay does not exist: $IDENTITY_COMPOSE_FILE" >&2
    exit 1
  fi
  ACTIVE_COMPOSE_ARGS+=(-f "$IDENTITY_COMPOSE_FILE")
fi

BACKEND_PERSISTENCE_COMPOSE_FILE="${TOS_BACKEND_PERSISTENCE_COMPOSE_FILE:-}"
if [ -n "$BACKEND_PERSISTENCE_COMPOSE_FILE" ]; then
  if [[ "$BACKEND_PERSISTENCE_COMPOSE_FILE" = /* ]]; then
    echo "TOS_BACKEND_PERSISTENCE_COMPOSE_FILE must be relative to the deployment root" >&2
    exit 1
  fi
  BACKEND_PERSISTENCE_COMPOSE_FILE="$(python3 - "$ROOT" "$BACKEND_PERSISTENCE_COMPOSE_FILE" <<'PY'
from pathlib import Path
import sys

root = Path(sys.argv[1]).resolve()
candidate = (root / sys.argv[2]).resolve()
try:
    candidate.relative_to(root)
except ValueError as error:
    raise SystemExit(
        "TOS_BACKEND_PERSISTENCE_COMPOSE_FILE escapes the deployment root"
    ) from error
print(candidate)
PY
)"
  if [ ! -f "$BACKEND_PERSISTENCE_COMPOSE_FILE" ]; then
    echo "Backend persistence Compose overlay does not exist: $BACKEND_PERSISTENCE_COMPOSE_FILE" >&2
    exit 1
  fi
  ACTIVE_COMPOSE_ARGS+=(-f "$BACKEND_PERSISTENCE_COMPOSE_FILE")
fi

BASE_COMPOSE_SERVICES="$(sudo docker compose "${ACTIVE_COMPOSE_ARGS[@]}" config --services)"
if ! grep -Fxq tos-identity <<<"$BASE_COMPOSE_SERVICES"; then
  echo "Refusing server update: the effective Compose configuration must define the tos-identity service" >&2
  exit 1
fi
if ! grep -Fxq tos-backend <<<"$BASE_COMPOSE_SERVICES"; then
  echo "Refusing server update: docker-compose.tos.yml must define the tos-backend service" >&2
  exit 1
fi

RUN_OBSERVER_ENABLED="${TOS_RUN_OBSERVER_ENABLED:-0}"
case "$RUN_OBSERVER_ENABLED" in
  0|1) ;;
  *)
    echo "TOS_RUN_OBSERVER_ENABLED must be exactly 0 or 1" >&2
    exit 1
    ;;
esac
if [ "$PRESERVE_RUN_OBSERVER" = "1" ] && [ "$RUN_OBSERVER_ENABLED" != "1" ]; then
  echo "TOS_PRESERVE_RUN_OBSERVER=1 requires TOS_RUN_OBSERVER_ENABLED=1" >&2
  exit 1
fi

RUN_OBSERVER_SERVICE=""
RUN_OBSERVER_ENV_FILE=""
RUN_OBSERVER_ROOT_ENV_ARGS=()
RUN_OBSERVER_SOURCE_AGENT_ENV_ARGS=()
if [ "$RUN_OBSERVER_ENABLED" = "1" ]; then
  if [ -z "${TOS_RUN_OBSERVER_ENV_FILE:-}" ]; then
    echo "Run Observer is enabled but TOS_RUN_OBSERVER_ENV_FILE is not set" >&2
    echo "Copy deploy/run-observer.env.example to a server-private file and pass its path explicitly" >&2
    exit 1
  fi

  RUN_OBSERVER_ENV_FILE="$TOS_RUN_OBSERVER_ENV_FILE"
  if [[ "$RUN_OBSERVER_ENV_FILE" != /* ]]; then
    RUN_OBSERVER_ENV_FILE="$ROOT/$RUN_OBSERVER_ENV_FILE"
  fi
  if [ ! -f "$RUN_OBSERVER_ENV_FILE" ]; then
    echo "Run Observer environment file does not exist: $RUN_OBSERVER_ENV_FILE" >&2
    exit 1
  fi

  # Agent signing root is infrastructure state, not a value an operator should
  # copy into LuenThai Agent. Reuse an explicit valid value when supplied;
  # otherwise create a server-private persistent overlay exactly once.
  CONFIGURED_SOURCE_AGENT_TOKEN="$(python3 - "$RUN_OBSERVER_ENV_FILE" <<'PY'
import sys

path = sys.argv[1]
for raw_line in open(path, encoding="utf-8-sig"):
    line = raw_line.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    key, value = line.split("=", 1)
    if key.strip() != "RUN_OBSERVER_SOURCE_AGENT_TOKEN":
        continue
    value = value.strip()
    if len(value) >= 2 and value[:1] == value[-1:] and value[0] in {'"', "'"}:
        value = value[1:-1]
    print(value, end="")
    break
PY
)"
  if [ "${#CONFIGURED_SOURCE_AGENT_TOKEN}" -lt 32 ] || [[ "$CONFIGURED_SOURCE_AGENT_TOKEN" == replace-* ]]; then
    RUN_OBSERVER_SOURCE_AGENT_SECRET_FILE="${TOS_RUN_OBSERVER_SOURCE_AGENT_SECRET_FILE:-$ROOT/deploy/private/run-observer-source-agent.env}"
    if [[ "$RUN_OBSERVER_SOURCE_AGENT_SECRET_FILE" != /* ]]; then
      RUN_OBSERVER_SOURCE_AGENT_SECRET_FILE="$ROOT/$RUN_OBSERVER_SOURCE_AGENT_SECRET_FILE"
    fi
    if [ ! -f "$RUN_OBSERVER_SOURCE_AGENT_SECRET_FILE" ]; then
      mkdir -p "$(dirname "$RUN_OBSERVER_SOURCE_AGENT_SECRET_FILE")"
      SOURCE_AGENT_SECRET_TMP="$(mktemp "${RUN_OBSERVER_SOURCE_AGENT_SECRET_FILE}.tmp.XXXXXX")"
      chmod 600 "$SOURCE_AGENT_SECRET_TMP"
      python3 - "$SOURCE_AGENT_SECRET_TMP" <<'PY'
import secrets
import sys

with open(sys.argv[1], "w", encoding="utf-8", newline="\n") as output:
    output.write("RUN_OBSERVER_SOURCE_AGENT_TOKEN=")
    output.write(secrets.token_urlsafe(48))
    output.write("\n")
PY
      mv "$SOURCE_AGENT_SECRET_TMP" "$RUN_OBSERVER_SOURCE_AGENT_SECRET_FILE"
      echo "Generated and persisted the private Source Agent signing root."
    fi
    PERSISTED_SOURCE_AGENT_TOKEN="$(python3 - "$RUN_OBSERVER_SOURCE_AGENT_SECRET_FILE" <<'PY'
import sys

prefix = "RUN_OBSERVER_SOURCE_AGENT_TOKEN="
for raw_line in open(sys.argv[1], encoding="utf-8-sig"):
    line = raw_line.strip()
    if line.startswith(prefix):
        print(line[len(prefix):].strip(), end="")
        break
PY
)"
    if [ "${#PERSISTED_SOURCE_AGENT_TOKEN}" -lt 32 ]; then
      echo "Persistent Source Agent signing root is invalid; refusing silent rotation: $RUN_OBSERVER_SOURCE_AGENT_SECRET_FILE" >&2
      exit 1
    fi
    chmod 600 "$RUN_OBSERVER_SOURCE_AGENT_SECRET_FILE"
    RUN_OBSERVER_SOURCE_AGENT_ENV_ARGS=(--env-file "$RUN_OBSERVER_SOURCE_AGENT_SECRET_FILE")
  fi

  # Passing any explicit --env-file makes Docker Compose stop loading the
  # deployment root .env automatically. Keep the existing server-private
  # values (for example n8n and release-write tokens), then layer the Run
  # Observer-specific environment on top.
  if [ -f "$ROOT/.env" ]; then
    RUN_OBSERVER_ROOT_ENV_ARGS=(--env-file "$ROOT/.env")
  fi

  ACTIVE_COMPOSE_ARGS=(
    "${RUN_OBSERVER_ROOT_ENV_ARGS[@]}"
    --env-file "$RUN_OBSERVER_ENV_FILE"
    "${RUN_OBSERVER_SOURCE_AGENT_ENV_ARGS[@]}"
    --profile run-observer
    "${ACTIVE_COMPOSE_ARGS[@]}"
    -f "$SRC/deploy/run-observer.compose.yml"
  )
  if ! sudo docker compose "${ACTIVE_COMPOSE_ARGS[@]}" config >/dev/null; then
    echo "Refusing server update: Run Observer overlay or private environment is invalid" >&2
    exit 1
  fi

  RUN_OBSERVER_COMPOSE_SERVICES="$(sudo docker compose "${ACTIVE_COMPOSE_ARGS[@]}" config --services)"
  if ! grep -Fxq run-observer <<<"$RUN_OBSERVER_COMPOSE_SERVICES"; then
    echo "Refusing server update: enabled Run Observer overlay must define run-observer" >&2
    exit 1
  fi
  if ! grep -Fxq tos-backend <<<"$RUN_OBSERVER_COMPOSE_SERVICES"; then
    echo "Refusing server update: Run Observer overlay must extend the existing tos-backend service" >&2
    exit 1
  fi
  if [ "$PRESERVE_RUN_OBSERVER" = "0" ]; then
    RUN_OBSERVER_SERVICE="run-observer"
  else
    echo "Preserving the active Run Observer service and source during this deployment."
  fi
else
  : # AI monitoring will not be reported as active unless Run Observer is enabled.
fi

if [ "$USE_PREBUILT_IDENTITY_JAR" = "1" ]; then
  ACTIVE_COMPOSE_ARGS+=(-f "$SRC/deploy/tos-identity/docker-compose.identity-prebuilt.yml")
fi
if [ "$ENABLE_FASTAPI_IDENTITY" = "1" ]; then
  ACTIVE_COMPOSE_ARGS+=(-f "$SRC/deploy/tos-identity/docker-compose.fastapi-identity.yml")
fi
if [ "$ENABLE_IDENTITY_MINIO_SHARED" = "1" ]; then
  ACTIVE_COMPOSE_ARGS+=(-f "$SRC/deploy/tos-identity/docker-compose.identity-minio-shared.yml")
fi

docker_compose() {
  sudo docker compose "${ACTIVE_COMPOSE_ARGS[@]}" "$@"
}

validate_fastapi_identity_compose_environment() {
  docker_compose config --format json 2>/dev/null | python3 -c '
import json
import sys

try:
    config = json.load(sys.stdin)
    environment = config["services"]["tos-backend"]["environment"]
except (json.JSONDecodeError, KeyError, TypeError) as error:
    raise SystemExit("FastAPI identity Compose configuration is incomplete") from error

if environment.get("TOS_FASTAPI_IDENTITY_MODE") != "server":
    raise SystemExit("FastAPI identity mode must be server")
proxy_secret = environment.get("TOS_FASTAPI_PROXY_SECRET")
if not isinstance(proxy_secret, str) or len(proxy_secret) < 32:
    raise SystemExit("FastAPI proxy secret is missing or too short")
' >/dev/null 2>&1
}

prepare_application_backup_root() {
  local backup_root="$ROOT/backups"
  local expected_owner=""
  if [ ! -e "$backup_root" ] && [ ! -L "$backup_root" ]; then
    mkdir -m 700 -- "$backup_root"
  fi
  if [ ! -d "$backup_root" ] || [ -L "$backup_root" ]; then
    echo "Deployment backup root must be a real directory" >&2
    return 1
  fi
  expected_owner="$(stat -c '%u:%g' "$ROOT"):700"
  if [ "$(stat -c '%u:%g:%a' "$backup_root")" != "$expected_owner" ]; then
    echo "Deployment backup root must match the deployment root owner and use mode 700" >&2
    return 1
  fi
  if [ ! -w "$backup_root" ]; then
    echo "Deployment backup root is not writable" >&2
    return 1
  fi
}

if [ "$ENABLE_FASTAPI_IDENTITY" = "1" ]; then
  if ! validate_fastapi_identity_compose_environment; then
    echo "FastAPI identity environment failed effective Compose validation" >&2
    exit 1
  fi
fi

restore_frontend_runtime_from_archive() {
  local runtime_backup="$1"
  docker_compose exec -T tos-frontend sh -lc \
    'set -eu; webroot=/usr/share/nginx/html; find "$webroot" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +; tar -C "$webroot" -xf -' \
    <"$runtime_backup" \
    && docker_compose exec -T tos-frontend nginx -s reload
}

sync_prebuilt_frontend_dist() {
  local checksum_file=""
  local runtime_backup=""
  local sync_failed=0
  local checksum_container_path="/tmp/tos-frontend-dist-$DEPLOY_ID.sha256"

  checksum_file="$(mktemp "${TMPDIR:-/tmp}/tos-frontend-dist.XXXXXX.sha256")"
  runtime_backup="$(mktemp "${TMPDIR:-/tmp}/tos-frontend-runtime.XXXXXX.tar")"
  if ! validate_prebuilt_frontend_dist "$checksum_file" >/dev/null; then
    rm -f -- "$checksum_file" "$runtime_backup"
    echo "Prebuilt frontend dist changed after preflight verification" >&2
    return 1
  fi
  if ! docker_compose exec -T tos-frontend sh -lc \
    'tar -C /usr/share/nginx/html -cf - .' >"$runtime_backup"; then
    rm -f -- "$checksum_file" "$runtime_backup"
    echo "Could not back up the current frontend container webroot" >&2
    return 1
  fi

  if ! tar -C "$ROOT/tms-frontend/dist" -cf - . \
    | docker_compose exec -T tos-frontend sh -lc \
      'set -eu; webroot=/usr/share/nginx/html; find "$webroot" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +; tar -C "$webroot" -xf -'; then
    sync_failed=1
  elif ! docker_compose exec -T tos-frontend sh -lc \
    "cat > '$checksum_container_path'" <"$checksum_file"; then
    sync_failed=1
  elif ! docker_compose exec -T tos-frontend sh -lc \
    "set -eu; cd /usr/share/nginx/html; test \"\$(find . -type f | wc -l | tr -d '[:space:]')\" = '$FRONTEND_DIST_FILE_COUNT'; test -z \"\$(find . -type l -print -quit)\"; sha256sum -c '$checksum_container_path' >/dev/null; rm -f -- '$checksum_container_path'"; then
    sync_failed=1
  elif ! docker_compose exec -T tos-frontend nginx -s reload; then
    sync_failed=1
  fi

  docker_compose exec -T tos-frontend rm -f -- "$checksum_container_path" >/dev/null 2>&1 || true
  if [ "$sync_failed" -ne 0 ]; then
    echo "Frontend runtime sync failed; restoring the previous container webroot" >&2
    if ! restore_frontend_runtime_from_archive "$runtime_backup"; then
      echo "Frontend runtime rollback also failed" >&2
    fi
    rm -f -- "$checksum_file" "$runtime_backup"
    return 1
  fi

  rm -f -- "$checksum_file" "$runtime_backup"
  echo "Frontend runtime now matches the single prebuilt dist ($FRONTEND_DIST_FILE_COUNT files)."
}

docker_compose_build_identity() {
  local -a identity_build_args=("$@")
  if [ "$USE_PREBUILT_IDENTITY_JAR" = "1" ]; then
    # 只将非敏感的 JRE 镜像引用作为构建参数传递，避免扩大提权范围。
    identity_build_args+=(--build-arg "TOS_IDENTITY_RUNTIME_BASE=$IDENTITY_RUNTIME_BASE")
  fi
  docker_compose build "${identity_build_args[@]}" tos-identity
}

if [ "$GRACEFUL_DEPLOY_ENABLED" = "1" ] || [ "$VALIDATE_CANDIDATES_BEFORE_SWITCH" = "1" ]; then
  test -f "$SRC/deploy/graceful-deploy-lib.sh" || {
    echo "Missing candidate validation library in package" >&2
    exit 1
  }
  TOS_GRACEFUL_DEPLOY_ID="$DEPLOY_ID"
  # shellcheck source=scripts/server/graceful-deploy-lib.sh
  source "$SRC/deploy/graceful-deploy-lib.sh"
fi

resolve_backend_image_reference() {
  local compose_json=""
  compose_json="$(docker_compose config --format json 2>/dev/null)" || return 1
  COMPOSE_CONFIG_JSON="$compose_json" python3 -c '
import json
import os
import re

payload = json.loads(os.environ["COMPOSE_CONFIG_JSON"])
service_name = "tos-backend"
service = payload.get("services", {}).get(service_name)
if not isinstance(service, dict):
    raise SystemExit("missing tos-backend service")
if "image" in service:
    image = service.get("image")
else:
    project = payload.get("name")
    if not isinstance(project, str) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", project):
        raise SystemExit("missing or invalid Compose project name")
    image = f"{project}-{service_name}"
if not isinstance(image, str):
    raise SystemExit("invalid tos-backend image reference")
print(image, end="")
'
}

verify_formal_backend_contracts() {
  if [ "$ENABLE_FASTAPI_IDENTITY" = "1" ]; then
    test "$(docker_compose exec -T tos-backend printenv TOS_FASTAPI_IDENTITY_MODE)" = server
    docker_compose exec -T tos-backend sh -lc 'test "${#TOS_FASTAPI_PROXY_SECRET}" -ge 32'
  fi
  if [ "$VALIDATE_BACKEND_PERSISTENCE" = "1" ]; then
    BACKEND_CONTAINER_ID=""
    if ! read_single_nonempty_command_line \
      BACKEND_CONTAINER_ID \
      docker_compose ps -q tos-backend; then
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
  fi
}

remove_started_graceful_candidates() {
  local backend_container_id="${1:-}"
  local frontend_container_id="${2:-}"
  local identity_container_id="${3:-}"
  if graceful_is_container_id "$backend_container_id"; then
    sudo docker rm -f "$backend_container_id" >/dev/null 2>&1 || true
  fi
  if graceful_is_container_id "$frontend_container_id"; then
    sudo docker rm -f "$frontend_container_id" >/dev/null 2>&1 || true
  fi
  if graceful_is_container_id "$identity_container_id"; then
    sudo docker rm -f "$identity_container_id" >/dev/null 2>&1 || true
  fi
}

verify_formal_service_image() {
  local service="$1"
  local expected_image_id="$2"
  local container_id=""
  local actual_image_id=""

  graceful_is_image_id "$expected_image_id" || {
    echo "Invalid validated image id for $service" >&2
    return 1
  }
  read_single_nonempty_command_line \
    container_id \
    docker_compose ps -q "$service" || return 1
  graceful_is_container_id "$container_id" || {
    echo "Invalid formal container id for $service" >&2
    return 1
  }
  read_single_nonempty_command_line \
    actual_image_id \
    sudo docker inspect --format '{{.Image}}' "$container_id" || return 1
  if ! graceful_is_image_id "$actual_image_id" || [ "$actual_image_id" != "$expected_image_id" ]; then
    echo "Formal container image does not match the validated image for $service" >&2
    return 1
  fi
}

verify_formal_service_images() {
  verify_formal_service_image tos-backend "$VALIDATED_BACKEND_IMAGE_ID" || return 1
  verify_formal_service_image tos-frontend "$VALIDATED_FRONTEND_IMAGE_ID" || return 1
  verify_formal_service_image tos-identity "$VALIDATED_IDENTITY_IMAGE_ID" || return 1
}

cleanup_validation_candidates_best_effort() {
  local candidate_id=""
  local candidate_name=""
  for candidate_id in "${VALIDATION_CANDIDATE_IDS[@]}"; do
    if graceful_is_container_id "$candidate_id"; then
      sudo docker rm -f "$candidate_id" >/dev/null 2>&1 || true
    fi
  done
  for candidate_name in "${VALIDATION_CANDIDATE_NAMES[@]}"; do
    if [ -n "$candidate_name" ]; then
      sudo docker rm -f "$candidate_name" >/dev/null 2>&1 || true
    fi
  done
}

cleanup_validation_candidates_strict() {
  local candidate_id=""
  for candidate_id in "${VALIDATION_CANDIDATE_IDS[@]}"; do
    if ! graceful_is_container_id "$candidate_id"; then
      continue
    fi
    if ! sudo docker rm -f "$candidate_id" >/dev/null; then
      echo "Failed to remove validated candidate container: $candidate_id" >&2
      return 1
    fi
    if sudo docker inspect "$candidate_id" >/dev/null 2>&1; then
      echo "Validated candidate container still exists after removal: $candidate_id" >&2
      return 1
    fi
  done
  require_graceful_candidate_port_free backend "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" || return 1
  require_graceful_candidate_port_free frontend "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" || return 1
  require_graceful_candidate_port_free identity "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT" || return 1
  VALIDATION_CANDIDATE_NAMES=()
  VALIDATION_CANDIDATE_IDS=()
}

require_validation_candidate_name_free() {
  local candidate_name="$1"
  if sudo docker inspect "$candidate_name" >/dev/null 2>&1; then
    echo "Candidate container name is already in use: $candidate_name" >&2
    return 1
  fi
}

require_validation_candidate_names_free() {
  local candidate_suffix="${DEPLOY_ID:0:48}"
  require_validation_candidate_name_free "tos-backend-candidate-$candidate_suffix" || return 1
  require_validation_candidate_name_free "tos-frontend-candidate-$candidate_suffix" || return 1
  require_validation_candidate_name_free "tos-identity-candidate-$candidate_suffix" || return 1
}

capture_preserved_run_observer_identity() {
  if ! read_single_nonempty_command_line \
    PRESERVED_RUN_OBSERVER_CONTAINER_ID \
    docker_compose ps -q run-observer; then
    echo "Cannot preserve Run Observer because its active container could not be resolved" >&2
    return 1
  fi
  if ! [[ "$PRESERVED_RUN_OBSERVER_CONTAINER_ID" =~ ^[0-9a-f]{64}$ ]]; then
    echo "Cannot preserve Run Observer because its container id is invalid" >&2
    return 1
  fi
  if ! read_single_nonempty_command_line \
    PRESERVED_RUN_OBSERVER_IMAGE_ID \
    sudo docker inspect --format '{{.Image}}' "$PRESERVED_RUN_OBSERVER_CONTAINER_ID"; then
    echo "Cannot preserve Run Observer because its image id could not be resolved" >&2
    return 1
  fi
  if ! [[ "$PRESERVED_RUN_OBSERVER_IMAGE_ID" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo "Cannot preserve Run Observer because its image id is invalid" >&2
    return 1
  fi
}

verify_preserved_run_observer_identity() {
  local current_container_id=""
  local current_image_id=""
  if ! read_single_nonempty_command_line \
    current_container_id \
    docker_compose ps -q run-observer; then
    echo "Run Observer container disappeared during the preserved deployment" >&2
    return 1
  fi
  if [ "$current_container_id" != "$PRESERVED_RUN_OBSERVER_CONTAINER_ID" ]; then
    echo "Run Observer container changed during the preserved deployment" >&2
    return 1
  fi
  if ! read_single_nonempty_command_line \
    current_image_id \
    sudo docker inspect --format '{{.Image}}' "$current_container_id"; then
    echo "Run Observer image could not be verified after deployment" >&2
    return 1
  fi
  if [ "$current_image_id" != "$PRESERVED_RUN_OBSERVER_IMAGE_ID" ]; then
    echo "Run Observer image changed during the preserved deployment" >&2
    return 1
  fi
}

require_graceful_candidate_port_free() {
  local label="$1"
  local port="$2"
  local listeners
  if ! listeners="$(ss -Hln "( sport = :$port )")"; then
    echo "Failed to inspect candidate port for $label" >&2
    return 1
  fi
  if [ -n "$listeners" ]; then
    echo "Candidate port is already in use for $label" >&2
    return 1
  fi
}

validate_server_update_candidates() {
  local backend_image_id=""
  local frontend_image_id=""
  local identity_image_id=""
  local backend_candidate_id=""
  local frontend_candidate_id=""
  local identity_candidate_id=""
  local rechecked_backend_image_id=""
  local rechecked_frontend_image_id=""
  local rechecked_identity_image_id=""
  local candidate_suffix="${DEPLOY_ID:0:48}"
  local backend_candidate_name="tos-backend-candidate-$candidate_suffix"
  local frontend_candidate_name="tos-frontend-candidate-$candidate_suffix"
  local identity_candidate_name="tos-identity-candidate-$candidate_suffix"

  VALIDATION_CANDIDATE_NAMES=()
  VALIDATION_CANDIDATE_IDS=()
  require_validation_candidate_name_free "$backend_candidate_name" || return 1
  require_validation_candidate_name_free "$frontend_candidate_name" || return 1
  require_validation_candidate_name_free "$identity_candidate_name" || return 1

  graceful_resolve_service_image_id tos-backend backend_image_id || return 1
  graceful_resolve_service_image_id tos-frontend frontend_image_id || return 1
  graceful_resolve_service_image_id tos-identity identity_image_id || return 1

  VALIDATION_CANDIDATE_NAMES=("$backend_candidate_name")
  if ! graceful_start_candidate \
    tos-backend "$backend_candidate_name" \
    "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" 8000 \
    "$backend_image_id" backend_candidate_id validation-only; then
    return 1
  fi
  VALIDATION_CANDIDATE_NAMES=()
  VALIDATION_CANDIDATE_IDS+=("$backend_candidate_id")

  VALIDATION_CANDIDATE_NAMES=("$frontend_candidate_name")
  if ! graceful_start_candidate \
    tos-frontend "$frontend_candidate_name" \
    "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" 80 \
    "$frontend_image_id" frontend_candidate_id validation-only; then
    return 1
  fi
  VALIDATION_CANDIDATE_NAMES=()
  VALIDATION_CANDIDATE_IDS+=("$frontend_candidate_id")

  VALIDATION_CANDIDATE_NAMES=("$identity_candidate_name")
  if ! graceful_start_candidate \
    tos-identity "$identity_candidate_name" \
    "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT" 8080 \
    "$identity_image_id" identity_candidate_id validation-only; then
    return 1
  fi
  VALIDATION_CANDIDATE_NAMES=()
  VALIDATION_CANDIDATE_IDS+=("$identity_candidate_id")

  if ! graceful_verify_backend "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" "$VERSION" ||
    ! graceful_verify_frontend "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" ||
    ! graceful_verify_identity "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT"; then
    return 1
  fi

  cleanup_validation_candidates_strict || return 1

  graceful_resolve_service_image_id tos-backend rechecked_backend_image_id || return 1
  graceful_resolve_service_image_id tos-frontend rechecked_frontend_image_id || return 1
  graceful_resolve_service_image_id tos-identity rechecked_identity_image_id || return 1
  if [ "$rechecked_backend_image_id" != "$backend_image_id" ] ||
    [ "$rechecked_frontend_image_id" != "$frontend_image_id" ] ||
    [ "$rechecked_identity_image_id" != "$identity_image_id" ]; then
    echo "Validated service image changed before the formal deployment" >&2
    return 1
  fi
  VALIDATED_BACKEND_IMAGE_ID="$backend_image_id"
  VALIDATED_FRONTEND_IMAGE_ID="$frontend_image_id"
  VALIDATED_IDENTITY_IMAGE_ID="$identity_image_id"
}

apply_graceful_server_update() {
  local backend_image_id=""
  local frontend_image_id=""
  local identity_image_id=""
  local backend_candidate_id=""
  local frontend_candidate_id=""
  local identity_candidate_id=""
  local candidate_suffix="${DEPLOY_ID:0:48}"
  local backend_candidate_name="tos-backend-candidate-$candidate_suffix"
  local frontend_candidate_name="tos-frontend-candidate-$candidate_suffix"
  local identity_candidate_name="tos-identity-candidate-$candidate_suffix"

  graceful_resolve_service_image_id tos-backend backend_image_id || return 1
  graceful_resolve_service_image_id tos-frontend frontend_image_id || return 1
  graceful_resolve_service_image_id tos-identity identity_image_id || return 1

  if ! graceful_start_candidate \
    tos-backend "$backend_candidate_name" \
    "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" 8000 \
    "$backend_image_id" backend_candidate_id; then
    return 1
  fi
  if ! graceful_start_candidate \
    tos-frontend "$frontend_candidate_name" \
    "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" 80 \
    "$frontend_image_id" frontend_candidate_id; then
    remove_started_graceful_candidates "$backend_candidate_id" "$frontend_candidate_id" "$identity_candidate_id"
    return 1
  fi
  if ! graceful_start_candidate \
    tos-identity "$identity_candidate_name" \
    "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT" 8080 \
    "$identity_image_id" identity_candidate_id; then
    remove_started_graceful_candidates "$backend_candidate_id" "$frontend_candidate_id" "$identity_candidate_id"
    return 1
  fi

  if ! graceful_write_state \
    candidates-ready \
    "$TOS_GRACEFUL_BACKEND_FORMAL_PORT" "$TOS_GRACEFUL_FRONTEND_FORMAL_PORT" \
    "$TOS_GRACEFUL_IDENTITY_FORMAL_PORT" \
    "$backend_candidate_id" "$frontend_candidate_id" "$identity_candidate_id" \
    "$backend_image_id" "$frontend_image_id" "$identity_image_id"; then
    remove_started_graceful_candidates "$backend_candidate_id" "$frontend_candidate_id" "$identity_candidate_id"
    return 1
  fi

  if ! graceful_verify_backend "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" "$VERSION" ||
    ! graceful_verify_frontend "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" ||
    ! graceful_verify_identity "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT"; then
    remove_started_graceful_candidates "$backend_candidate_id" "$frontend_candidate_id" "$identity_candidate_id"
    rm -f -- "$TOS_GRACEFUL_STATE_FILE"
    return 1
  fi

  if ! graceful_switch_upstreams \
    "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" \
    "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT"; then
    remove_started_graceful_candidates "$backend_candidate_id" "$frontend_candidate_id" "$identity_candidate_id"
    rm -f -- "$TOS_GRACEFUL_STATE_FILE"
    return 1
  fi
  if ! graceful_write_state \
    candidate-active \
    "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" \
    "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT" \
    "$backend_candidate_id" "$frontend_candidate_id" "$identity_candidate_id" \
    "$backend_image_id" "$frontend_image_id" "$identity_image_id"; then
    graceful_switch_upstreams \
      "$TOS_GRACEFUL_BACKEND_FORMAL_PORT" "$TOS_GRACEFUL_FRONTEND_FORMAL_PORT" \
      "$TOS_GRACEFUL_IDENTITY_FORMAL_PORT" || true
    return 1
  fi

  if ! verify_public_active_tos_routes; then
    if graceful_verify_backend "$TOS_GRACEFUL_BACKEND_FORMAL_PORT" "$VERSION" &&
      graceful_verify_frontend "$TOS_GRACEFUL_FRONTEND_FORMAL_PORT" &&
      graceful_verify_identity "$TOS_GRACEFUL_IDENTITY_FORMAL_PORT" &&
      graceful_switch_upstreams \
        "$TOS_GRACEFUL_BACKEND_FORMAL_PORT" "$TOS_GRACEFUL_FRONTEND_FORMAL_PORT" \
        "$TOS_GRACEFUL_IDENTITY_FORMAL_PORT"; then
      graceful_write_state \
        formal-active \
        "$TOS_GRACEFUL_BACKEND_FORMAL_PORT" "$TOS_GRACEFUL_FRONTEND_FORMAL_PORT" \
        "$TOS_GRACEFUL_IDENTITY_FORMAL_PORT" \
        "$backend_candidate_id" "$frontend_candidate_id" "$identity_candidate_id" \
        "$backend_image_id" "$frontend_image_id" "$identity_image_id" || true
      if graceful_wait_for_drain candidate-backend "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" &&
        graceful_wait_for_drain candidate-frontend "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" &&
        graceful_wait_for_drain candidate-identity "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT"; then
        graceful_remove_candidates \
          "$backend_candidate_id" "$frontend_candidate_id" "$identity_candidate_id" || true
        rm -f -- "$TOS_GRACEFUL_STATE_FILE"
      fi
    fi
    return 1
  fi

  graceful_wait_for_drain formal-backend "$TOS_GRACEFUL_BACKEND_FORMAL_PORT" || return 1
  graceful_wait_for_drain formal-frontend "$TOS_GRACEFUL_FRONTEND_FORMAL_PORT" || return 1
  graceful_wait_for_drain formal-identity "$TOS_GRACEFUL_IDENTITY_FORMAL_PORT" || return 1
  graceful_write_state \
    formal-replacing \
    "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" \
    "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT" \
    "$backend_candidate_id" "$frontend_candidate_id" "$identity_candidate_id" \
    "$backend_image_id" "$frontend_image_id" "$identity_image_id" || return 1

  if [ "$PRESERVE_RUN_OBSERVER" = "1" ]; then
    docker_compose up -d --no-deps tos-backend tos-frontend tos-identity || return 1
  else
    docker_compose up -d tos-backend tos-frontend tos-identity || return 1
  fi
  verify_formal_service_image tos-backend "$backend_image_id" || return 1
  verify_formal_service_image tos-frontend "$frontend_image_id" || return 1
  verify_formal_service_image tos-identity "$identity_image_id" || return 1
  graceful_verify_backend "$TOS_GRACEFUL_BACKEND_FORMAL_PORT" "$VERSION" || return 1
  graceful_verify_frontend "$TOS_GRACEFUL_FRONTEND_FORMAL_PORT" || return 1
  graceful_verify_identity "$TOS_GRACEFUL_IDENTITY_FORMAL_PORT" || return 1
  verify_formal_backend_contracts || return 1

  if [ -n "$RUN_OBSERVER_SERVICE" ]; then
    docker_compose up -d "$RUN_OBSERVER_SERVICE" || return 1
    wait_for_command "Run Observer readiness" verify_local_run_observer_readiness || return 1
  fi

  if ! graceful_switch_upstreams \
    "$TOS_GRACEFUL_BACKEND_FORMAL_PORT" "$TOS_GRACEFUL_FRONTEND_FORMAL_PORT" \
    "$TOS_GRACEFUL_IDENTITY_FORMAL_PORT"; then
    graceful_write_state \
      rollback-required \
      "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" \
      "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT" \
      "$backend_candidate_id" "$frontend_candidate_id" "$identity_candidate_id" \
      "$backend_image_id" "$frontend_image_id" "$identity_image_id" || true
    return 1
  fi
  graceful_write_state \
    formal-active \
    "$TOS_GRACEFUL_BACKEND_FORMAL_PORT" "$TOS_GRACEFUL_FRONTEND_FORMAL_PORT" \
    "$TOS_GRACEFUL_IDENTITY_FORMAL_PORT" \
    "$backend_candidate_id" "$frontend_candidate_id" "$identity_candidate_id" \
    "$backend_image_id" "$frontend_image_id" "$identity_image_id" || return 1

  if ! verify_public_active_tos_routes; then
    if graceful_switch_upstreams \
      "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" \
      "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT"; then
      graceful_write_state \
        candidate-active \
        "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" \
        "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT" \
        "$backend_candidate_id" "$frontend_candidate_id" "$identity_candidate_id" \
        "$backend_image_id" "$frontend_image_id" "$identity_image_id" || true
    fi
    return 1
  fi

  graceful_wait_for_drain candidate-backend "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" || return 1
  graceful_wait_for_drain candidate-frontend "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" || return 1
  graceful_wait_for_drain candidate-identity "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT" || return 1
  graceful_remove_candidates \
    "$backend_candidate_id" "$frontend_candidate_id" "$identity_candidate_id" || return 1
  rm -f -- "$TOS_GRACEFUL_STATE_FILE"
}

validate_public_url_contract
validate_local_identity_readiness_url

FRONTEND_IMAGE_ID=""
if ! read_single_nonempty_command_line \
  FRONTEND_IMAGE_ID \
  sudo docker compose -f docker-compose.tos.yml images -q tos-frontend; then
  echo "Refusing server update: tos-frontend has no pre-existing image; server-side frontend builds are forbidden" >&2
  exit 1
fi

if [ "$VALIDATE_BACKEND_PERSISTENCE" = "1" ]; then
  PERSISTENCE_VALIDATOR_ARGS=(
    --approved-host-root "$BACKEND_APPROVED_HOST_ROOT"
    --expected-host-dir "$BACKEND_HOST_DATA_DIR"
    --expected-container-dir "$BACKEND_CONTAINER_DATA_DIR"
    --require-upload-backup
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
  if ! docker_compose config --format json 2>/dev/null \
    | python3 "$SRC/deploy/validate-backend-persistence.py" \
      --input-kind compose \
      "${PERSISTENCE_VALIDATOR_ARGS[@]}" >/dev/null 2>&1; then
    fail_persistence_preflight
  fi
fi
if [ "$GRACEFUL_DEPLOY_ENABLED" = "1" ]; then
  graceful_validate_configuration
  graceful_acquire_lock
  require_graceful_candidate_port_free backend "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT"
  require_graceful_candidate_port_free frontend "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT"
  require_graceful_candidate_port_free identity "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT"
elif [ "$VALIDATE_CANDIDATES_BEFORE_SWITCH" = "1" ]; then
  graceful_validate_candidate_configuration
  graceful_acquire_lock
  require_graceful_candidate_port_free backend "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT"
  require_graceful_candidate_port_free frontend "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT"
  require_graceful_candidate_port_free identity "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT"
  require_validation_candidate_names_free
fi
initialize_public_probe_dir
if [ "$PRESERVE_RUN_OBSERVER" = "1" ]; then
  capture_preserved_run_observer_identity
fi
prepare_application_backup_root
mkdir -p .deploy_uploads/applied

cp -a tms-backend "backups/tms-backend.$DEPLOY_ID"
cp -a tms-frontend "backups/tms-frontend.$DEPLOY_ID"
if [ -d tms-identity-service ]; then
  cp -a tms-identity-service "backups/tms-identity-service.$DEPLOY_ID"
fi
if [ "$PRESERVE_RUN_OBSERVER" = "0" ] && [ -d run-observer ]; then
  cp -a run-observer "backups/run-observer.$DEPLOY_ID"
fi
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

mkdir -p tms-identity-service
rm -rf tms-identity-service/src
cp -a "$SRC/tms-identity-service/src" tms-identity-service/
cp -a "$SRC/tms-identity-service/pom.xml" tms-identity-service/
cp -a "$SRC/tms-identity-service/Dockerfile" tms-identity-service/
cp -a "$SRC/tms-identity-service/.dockerignore" tms-identity-service/
if [ "$USE_PREBUILT_IDENTITY_JAR" = "1" ]; then
  cp -a "$SRC/tms-identity-service/Dockerfile.prebuilt" tms-identity-service/
  mkdir -p tms-identity-service/target
  rm -f tms-identity-service/target/tms-identity-service-*.jar
  cp -a "$SRC/tms-identity-service/target/tms-identity-service-0.1.0-SNAPSHOT.jar" tms-identity-service/target/
fi

if [ "$PRESERVE_RUN_OBSERVER" = "0" ]; then
  rm -rf run-observer
  cp -a "$SRC/run-observer" run-observer
  mkdir -p deploy
  cp -a "$SRC/deploy/run-observer.compose.yml" deploy/run-observer.compose.yml
  cp -a "$SRC/deploy/run-observer.env.example" deploy/run-observer.env.example
fi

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

if [ -n "$RUN_OBSERVER_SERVICE" ]; then
  docker_compose build "${BUILD_ARGS[@]}" tos-backend "$RUN_OBSERVER_SERVICE"
else
  docker_compose build "${BUILD_ARGS[@]}" tos-backend
fi
if [ "$VALIDATE_BACKEND_PERSISTENCE" = "1" ]; then
  BACKEND_IMAGE_REFERENCE=""
  if ! read_single_nonempty_command_line \
    BACKEND_IMAGE_REFERENCE \
    resolve_backend_image_reference; then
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
fi
if [ "$GRACEFUL_DEPLOY_ENABLED" = "1" ] || [ "$VALIDATE_CANDIDATES_BEFORE_SWITCH" = "1" ]; then
  docker_compose_build_identity "${BUILD_ARGS[@]}"
fi
if [ "$GRACEFUL_DEPLOY_ENABLED" = "1" ]; then
  apply_graceful_server_update
else
  if [ "$VALIDATE_CANDIDATES_BEFORE_SWITCH" = "1" ]; then
    validate_server_update_candidates
  fi
  if [ -n "$RUN_OBSERVER_SERVICE" ]; then
    docker_compose up -d "$RUN_OBSERVER_SERVICE" tos-backend tos-frontend
  elif [ "$PRESERVE_RUN_OBSERVER" = "1" ]; then
    docker_compose up -d --no-deps tos-backend tos-frontend
  else
    docker_compose up -d tos-backend tos-frontend
  fi
  verify_formal_backend_contracts
  if [ "$VALIDATE_CANDIDATES_BEFORE_SWITCH" = "0" ]; then
    docker_compose_build_identity "${BUILD_ARGS[@]}"
  fi
  if [ "$PRESERVE_RUN_OBSERVER" = "1" ]; then
    docker_compose up -d --no-deps tos-identity
  else
    docker_compose up -d tos-identity
  fi
  if [ "$VALIDATE_CANDIDATES_BEFORE_SWITCH" = "1" ]; then
    verify_formal_service_images
  fi
  if [ "$PRESERVE_RUN_OBSERVER" = "1" ]; then
    verify_preserved_run_observer_identity
  fi
fi
docker_compose up -d --no-build tos-frontend
sync_prebuilt_frontend_dist
docker_compose ps

wait_for_command "backend API" curl -fsS http://127.0.0.1:18000/
wait_for_command "frontend static site" curl -fsSI http://127.0.0.1:18080/
wait_for_command "identity readiness" verify_local_identity_readiness
if [ -n "$RUN_OBSERVER_SERVICE" ]; then
  wait_for_command "Run Observer readiness" verify_local_run_observer_readiness
fi
wait_for_command "public TOS portal" verify_public_tos_portal
wait_for_command "public backend installer versions" verify_public_backend_installer_versions
wait_for_command "public identity capabilities" verify_public_identity_capabilities
wait_for_command "public identity login write route" verify_public_identity_write_routing
wait_for_command "public Cloudreve ping" verify_public_cloudreve_ping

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

if [ "$PRESERVE_RUN_OBSERVER" = "1" ]; then
  verify_preserved_run_observer_identity
fi

if [ -n "${PKG:-}" ] && [ -f "$PKG" ]; then
  mv "$PKG" ".deploy_uploads/applied/"
fi

if [ "$RUN_OBSERVER_ENABLED" = "1" ]; then
  echo "Run Observer integration: ENABLED and readiness verified"
else
  echo "Run Observer integration: DISABLED (explicit opt-in required)"
fi
echo "Applied TOS server update $VERSION with deployId=$DEPLOY_ID"
