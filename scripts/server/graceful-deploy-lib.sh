#!/usr/bin/env bash

# This file is sourced by the server apply script. Loading it must not mutate the host.
TOS_GRACEFUL_DEPLOY_ENABLED="${TOS_GRACEFUL_DEPLOY_ENABLED-0}"
TOS_GRACEFUL_BACKEND_FORMAL_PORT="${TOS_GRACEFUL_BACKEND_FORMAL_PORT-18000}"
TOS_GRACEFUL_FRONTEND_FORMAL_PORT="${TOS_GRACEFUL_FRONTEND_FORMAL_PORT-18080}"
TOS_GRACEFUL_BACKEND_CANDIDATE_PORT="${TOS_GRACEFUL_BACKEND_CANDIDATE_PORT-18001}"
TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT="${TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT-18081}"
TOS_GRACEFUL_IDENTITY_FORMAL_PORT="${TOS_GRACEFUL_IDENTITY_FORMAL_PORT-18089}"
TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT="${TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT-18090}"
TOS_GRACEFUL_DRAIN_TIMEOUT_SECONDS="${TOS_GRACEFUL_DRAIN_TIMEOUT_SECONDS-3600}"
TOS_GRACEFUL_ACTIVE_UPSTREAM_FILE="${TOS_GRACEFUL_ACTIVE_UPSTREAM_FILE-/etc/nginx/conf.d/tos-active-upstreams.conf}"
TOS_GRACEFUL_DEPLOY_ID="${TOS_GRACEFUL_DEPLOY_ID-deploy-$$}"
TOS_GRACEFUL_STATE_FILE="${TOS_GRACEFUL_STATE_FILE-${TOS_ROOT:-/srv/tos}/.deploy_uploads/graceful-state.json}"
TOS_GRACEFUL_LOCK_FILE="${TOS_GRACEFUL_LOCK_FILE-${TOS_ROOT:-/srv/tos}/.deploy.lock}"
TOS_VERIFY_RETRIES="${TOS_VERIFY_RETRIES-30}"
TOS_VERIFY_DELAY="${TOS_VERIFY_DELAY-2}"

graceful_error() {
  printf 'ERROR: %s\n' "$*" >&2
  return 1
}

graceful_is_decimal_in_range() {
  local value="$1"
  local minimum="$2"
  local maximum="$3"
  [[ "$value" =~ ^[0-9]+$ ]] || return 1
  [ "$value" -ge "$minimum" ] && [ "$value" -le "$maximum" ]
}

graceful_is_container_id() {
  [[ "$1" =~ ^[0-9a-f]{64}$ ]]
}

graceful_is_image_id() {
  [[ "$1" =~ ^sha256:[0-9a-f]{64}$ ]]
}

graceful_validate_output_variable() {
  [[ "$1" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || graceful_error "invalid output variable name"
}

graceful_mktemp_file() {
  mktemp "${TMPDIR:-/tmp}/tos-graceful.XXXXXX"
}

graceful_mktemp_dir() {
  mktemp -d "${TMPDIR:-/tmp}/tos-graceful.XXXXXX"
}

graceful_render_upstreams() {
  local backend_port="$1"
  local frontend_port="$2"
  local identity_port="$3"
  local output_file="$4"
  cat > "$output_file" <<EOF
upstream tos_backend_active {
    server 127.0.0.1:${backend_port};
}

upstream tos_frontend_active {
    server 127.0.0.1:${frontend_port};
}

upstream tos-identity-active {
    server 127.0.0.1:${identity_port};
}
EOF
}

graceful_validate_port_triplet() {
  local backend_port="$1"
  local frontend_port="$2"
  local identity_port="$3"
  if [ "$backend_port" = "$TOS_GRACEFUL_BACKEND_FORMAL_PORT" ] &&
    [ "$frontend_port" = "$TOS_GRACEFUL_FRONTEND_FORMAL_PORT" ] &&
    [ "$identity_port" = "$TOS_GRACEFUL_IDENTITY_FORMAL_PORT" ]; then
    return 0
  fi
  if [ "$backend_port" = "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" ] &&
    [ "$frontend_port" = "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" ] &&
    [ "$identity_port" = "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT" ]; then
    return 0
  fi
  graceful_error "unapproved graceful upstream port triplet"
}

graceful_validate_active_upstream_file() {
  local active_file="$TOS_GRACEFUL_ACTIVE_UPSTREAM_FILE"
  [ -f "$active_file" ] || {
    graceful_error "active upstream file must be a regular file"
    return 1
  }
  [ ! -L "$active_file" ] || {
    graceful_error "active upstream file must not be a symlink"
    return 1
  }

  local metadata
  metadata="$(stat -c '%u:%g:%a' "$active_file")" || return 1
  [ "$metadata" = "0:0:644" ] || {
    graceful_error "active upstream file must be root:root mode 0644"
    return 1
  }

  python3 - "$active_file" \
    "$TOS_GRACEFUL_BACKEND_FORMAL_PORT" "$TOS_GRACEFUL_FRONTEND_FORMAL_PORT" \
    "$TOS_GRACEFUL_IDENTITY_FORMAL_PORT" \
    "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" \
    "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT" <<'PY' || return 1
from pathlib import Path
import sys

path = Path(sys.argv[1])
ports = tuple(int(value) for value in sys.argv[2:])
source = path.read_text(encoding="utf-8")


def render(backend_port: int, frontend_port: int, identity_port: int) -> str:
    return (
        "upstream tos_backend_active {\n"
        f"    server 127.0.0.1:{backend_port};\n"
        "}\n\n"
        "upstream tos_frontend_active {\n"
        f"    server 127.0.0.1:{frontend_port};\n"
        "}\n\n"
        "upstream tos-identity-active {\n"
        f"    server 127.0.0.1:{identity_port};\n"
        "}\n"
    )


allowed = {
    render(ports[0], ports[1], ports[2]),
    render(ports[3], ports[4], ports[5]),
}
if source not in allowed:
    raise SystemExit("active upstream file contains unapproved content")
PY
}

graceful_assert_active_ports() {
  local backend_port="$1"
  local frontend_port="$2"
  local identity_port="$3"
  local expected_file
  expected_file="$(graceful_mktemp_file)" || return 1
  graceful_render_upstreams "$backend_port" "$frontend_port" "$identity_port" "$expected_file"
  if ! cmp -s -- "$expected_file" "$TOS_GRACEFUL_ACTIVE_UPSTREAM_FILE"; then
    rm -f -- "$expected_file"
    graceful_error "active upstream ports do not match the expected triplet"
    return 1
  fi
  rm -f -- "$expected_file"
}

graceful_validate_candidate_configuration() {
  [ -n "${TOS_ROOT:-}" ] || {
    graceful_error "TOS_ROOT is required"
    return 1
  }
  [ -d "$TOS_ROOT" ] || {
    graceful_error "TOS_ROOT must be an existing directory"
    return 1
  }

  graceful_is_decimal_in_range "$TOS_VERIFY_RETRIES" 1 300 ||
    { graceful_error "TOS_VERIFY_RETRIES must be 1 through 300"; return 1; }
  graceful_is_decimal_in_range "$TOS_VERIFY_DELAY" 0 60 ||
    { graceful_error "TOS_VERIFY_DELAY must be 0 through 60"; return 1; }
  [ "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" = "18001" ] ||
    { graceful_error "backend candidate port must be 18001"; return 1; }
  [ "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" = "18081" ] ||
    { graceful_error "frontend candidate port must be 18081"; return 1; }
  [ "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT" = "18090" ] ||
    { graceful_error "identity candidate port must be 18090"; return 1; }
  [[ "$TOS_GRACEFUL_DEPLOY_ID" =~ ^[A-Za-z0-9._-]{1,96}$ ]] ||
    { graceful_error "invalid graceful deploy id"; return 1; }
  [ ! -L "$TOS_GRACEFUL_LOCK_FILE" ] || {
    graceful_error "graceful lock file must not be a symlink"
    return 1
  }

  python3 - "$TOS_ROOT" "$TOS_GRACEFUL_LOCK_FILE" <<'PY' || return 1
import os
from pathlib import Path
import stat
import sys

root = Path(sys.argv[1])
lock_file = Path(sys.argv[2])
if not root.is_absolute() or not lock_file.is_absolute():
    raise SystemExit("candidate validation paths must be absolute")


def reject_symlink_components(path: Path) -> None:
    cursor = path
    while True:
        try:
            mode = os.lstat(cursor).st_mode
        except FileNotFoundError:
            pass
        else:
            if stat.S_ISLNK(mode):
                raise SystemExit("candidate validation paths must not contain symlinks")
        if cursor.parent == cursor:
            return
        cursor = cursor.parent


reject_symlink_components(root)
reject_symlink_components(lock_file)
resolved_root = root.resolve(strict=True)
resolved_parent = lock_file.parent.resolve(strict=True)
if resolved_parent != resolved_root and resolved_root not in resolved_parent.parents:
    raise SystemExit("candidate validation lock file must stay under TOS_ROOT")
PY

  declare -F docker_compose >/dev/null || {
    graceful_error "docker_compose function is required"
    return 1
  }
  for command in curl docker flock python3 ss sudo; do
    command -v "$command" >/dev/null 2>&1 || {
      graceful_error "required command is missing: $command"
      return 1
    }
  done
}

graceful_validate_configuration() {
  [ "$TOS_GRACEFUL_DEPLOY_ENABLED" = "1" ] || {
    graceful_error "TOS_GRACEFUL_DEPLOY_ENABLED must be 1"
    return 1
  }
  [ -n "${TOS_ROOT:-}" ] || {
    graceful_error "TOS_ROOT is required"
    return 1
  }
  [ -d "$TOS_ROOT" ] || {
    graceful_error "TOS_ROOT must be an existing directory"
    return 1
  }

  graceful_is_decimal_in_range "$TOS_GRACEFUL_DRAIN_TIMEOUT_SECONDS" 60 7200 ||
    { graceful_error "TOS_GRACEFUL_DRAIN_TIMEOUT_SECONDS must be 60 through 7200"; return 1; }
  graceful_is_decimal_in_range "$TOS_VERIFY_RETRIES" 1 300 ||
    { graceful_error "TOS_VERIFY_RETRIES must be 1 through 300"; return 1; }
  graceful_is_decimal_in_range "$TOS_VERIFY_DELAY" 0 60 ||
    { graceful_error "TOS_VERIFY_DELAY must be 0 through 60"; return 1; }

  [ "$TOS_GRACEFUL_BACKEND_FORMAL_PORT" = "18000" ] ||
    { graceful_error "backend formal port must be 18000"; return 1; }
  [ "$TOS_GRACEFUL_FRONTEND_FORMAL_PORT" = "18080" ] ||
    { graceful_error "frontend formal port must be 18080"; return 1; }
  [ "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" = "18001" ] ||
    { graceful_error "backend candidate port must be 18001"; return 1; }
  [ "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" = "18081" ] ||
    { graceful_error "frontend candidate port must be 18081"; return 1; }
  [ "$TOS_GRACEFUL_IDENTITY_FORMAL_PORT" = "18089" ] ||
    { graceful_error "identity formal port must be 18089"; return 1; }
  [ "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT" = "18090" ] ||
    { graceful_error "identity candidate port must be 18090"; return 1; }
  [[ "$TOS_GRACEFUL_DEPLOY_ID" =~ ^[A-Za-z0-9._-]{1,96}$ ]] ||
    { graceful_error "invalid graceful deploy id"; return 1; }

  python3 - "$TOS_ROOT" "$TOS_GRACEFUL_ACTIVE_UPSTREAM_FILE" \
    "$TOS_GRACEFUL_STATE_FILE" "$TOS_GRACEFUL_LOCK_FILE" <<'PY' || return 1
import os
from pathlib import Path
import stat
import sys

root = Path(sys.argv[1])
paths = [Path(value) for value in sys.argv[2:]]
if not root.is_absolute() or any(not path.is_absolute() for path in paths):
    raise SystemExit("graceful deploy paths must be absolute")


def reject_symlink_components(path: Path) -> None:
    cursor = path
    while True:
        try:
            mode = os.lstat(cursor).st_mode
        except FileNotFoundError:
            pass
        else:
            if stat.S_ISLNK(mode):
                raise SystemExit("graceful deploy paths must not contain symlinks")
        if cursor.parent == cursor:
            return
        cursor = cursor.parent


for candidate in [root, *paths]:
    reject_symlink_components(candidate)

resolved_root = root.resolve(strict=True)
for private_path in paths[1:]:
    resolved_parent = private_path.parent.resolve(strict=True)
    if resolved_parent != resolved_root and resolved_root not in resolved_parent.parents:
        raise SystemExit("graceful state and lock files must stay under TOS_ROOT")
PY

  [ ! -e "$TOS_GRACEFUL_STATE_FILE" ] || {
    graceful_error "an unfinished graceful deploy state file already exists"
    return 1
  }
  graceful_validate_active_upstream_file || return 1
  graceful_assert_active_ports \
    "$TOS_GRACEFUL_BACKEND_FORMAL_PORT" \
    "$TOS_GRACEFUL_FRONTEND_FORMAL_PORT" \
    "$TOS_GRACEFUL_IDENTITY_FORMAL_PORT" || return 1
  declare -F docker_compose >/dev/null || {
    graceful_error "docker_compose function is required"
    return 1
  }
  for command in curl docker flock nginx python3 ss sudo systemctl; do
    command -v "$command" >/dev/null 2>&1 || {
      graceful_error "required command is missing: $command"
      return 1
    }
  done
}

graceful_acquire_lock() {
  local lock_parent
  lock_parent="$(dirname -- "$TOS_GRACEFUL_LOCK_FILE")"
  [ -d "$lock_parent" ] || graceful_error "graceful lock parent directory is missing"
  [ ! -L "$TOS_GRACEFUL_LOCK_FILE" ] || {
    graceful_error "graceful lock file must not be a symlink"
    return 1
  }

  exec {TOS_GRACEFUL_LOCK_FD}>"$TOS_GRACEFUL_LOCK_FILE" || return 1
  if ! flock -n "$TOS_GRACEFUL_LOCK_FD"; then
    exec {TOS_GRACEFUL_LOCK_FD}>&-
    graceful_error "another server deployment is already running"
    return 1
  fi
  export TOS_GRACEFUL_LOCK_FD
}

graceful_resolve_service_image_id() {
  local service="$1"
  local output_variable="$2"
  graceful_validate_output_variable "$output_variable" || return 1
  case "$service" in
    tos-backend|tos-frontend|tos-identity) ;;
    *) graceful_error "unsupported graceful service: $service"; return 1 ;;
  esac

  local image_reference image_id
  image_reference="$(docker_compose config --format json 2>/dev/null | python3 -c '
import json
import re
import sys

service_name = sys.argv[1]
payload = json.load(sys.stdin)
service = payload.get("services", {}).get(service_name)
if not isinstance(service, dict):
    raise SystemExit("missing graceful service")
image = service.get("image")
if image is None:
    project = payload.get("name")
    if not isinstance(project, str) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", project):
        raise SystemExit("missing or invalid Compose project name")
    image = f"{project}-{service_name}"
if not isinstance(image, str) or not image or "\n" in image or len(image) > 512:
    raise SystemExit("invalid graceful service image reference")
print(image, end="")
' "$service")" || return 1
  image_id="$(sudo docker image inspect --format '{{.Id}}' "$image_reference")" || return 1
  graceful_is_image_id "$image_id" || {
    graceful_error "service image id is empty, multiline, or invalid for $service"
    return 1
  }
  printf -v "$output_variable" '%s' "$image_id"
}

graceful_start_candidate() {
  local service="$1"
  local container_name="$2"
  local host_port="$3"
  local container_port="$4"
  local expected_image_id="$5"
  local output_variable="$6"
  local candidate_mode="${7:-full}"

  case "$service:$host_port:$container_port" in
    "tos-backend:$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT:8000"|\
    "tos-frontend:$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT:80"|\
    "tos-identity:$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT:8080") ;;
    *) graceful_error "unsupported graceful candidate service or port mapping"; return 1 ;;
  esac
  [[ "$container_name" =~ ^tos-(backend|frontend|identity)-candidate-[A-Za-z0-9._-]{1,64}$ ]] || {
    graceful_error "invalid candidate container name"
    return 1
  }
  graceful_is_image_id "$expected_image_id" || {
    graceful_error "invalid expected candidate image id"
    return 1
  }
  graceful_validate_output_variable "$output_variable" || return 1

  case "$candidate_mode" in
    full|validation-only) ;;
    *) graceful_error "unsupported graceful candidate mode"; return 1 ;;
  esac

  local container_id
  local -a run_args=(
    run -d --no-deps
    --name "$container_name"
    -p "127.0.0.1:${host_port}:${container_port}"
  )
  if [ "$candidate_mode" = "validation-only" ] && [ "$service" = "tos-backend" ]; then
    run_args+=(
      --entrypoint python
      -e TOS_AGENT_ENABLED=false
      -e RUN_OBSERVER_URL=
      "$service"
      -m uvicorn main:app
      --host 0.0.0.0 --port 8000 --lifespan off
    )
  elif [ "$candidate_mode" = "validation-only" ] && [ "$service" = "tos-identity" ]; then
    run_args+=(
      -e SPRING_FLYWAY_ENABLED=false
      -e TOS_IDENTITY_CANDIDATE_SAFE_MODE=true
      "$service"
    )
  else
    run_args+=("$service")
  fi
  container_id="$(docker_compose "${run_args[@]}")" || return 1
  if ! graceful_is_container_id "$container_id"; then
    graceful_error "candidate container id is empty, multiline, or invalid"
    return 1
  fi

  local actual_image_id
  actual_image_id="$(sudo docker inspect --format '{{.Image}}' "$container_id")" || {
    sudo docker rm -f "$container_id" >/dev/null 2>&1 || true
    return 1
  }
  if ! graceful_is_image_id "$actual_image_id" || [ "$actual_image_id" != "$expected_image_id" ]; then
    sudo docker rm -f "$container_id" >/dev/null 2>&1 || true
    graceful_error "candidate image id does not match the built service image"
    return 1
  fi
  printf -v "$output_variable" '%s' "$container_id"
}

graceful_verify_backend() {
  local port="$1"
  local expected_version="$2"
  [ "$port" = "$TOS_GRACEFUL_BACKEND_FORMAL_PORT" ] || [ "$port" = "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT" ] || {
    graceful_error "unapproved backend verification port"
    return 1
  }
  [ -n "$expected_version" ] && [ "${#expected_version}" -le 128 ] || {
    graceful_error "invalid expected backend version"
    return 1
  }

  local response_file status attempt
  response_file="$(graceful_mktemp_file)" || return 1
  for ((attempt = 1; attempt <= TOS_VERIFY_RETRIES; attempt += 1)); do
    status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
      --max-time 15 "http://127.0.0.1:${port}/")" || status=""
    if [ "$status" = "200" ] && python3 - "$response_file" "$expected_version" <<'PY'
import json
from pathlib import Path
import sys

try:
    payload = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
except (OSError, UnicodeError, json.JSONDecodeError):
    raise SystemExit(1)
if payload.get("version") != sys.argv[2]:
    raise SystemExit(1)
PY
    then
      rm -f -- "$response_file"
      return 0
    fi
    if [ "$attempt" -lt "$TOS_VERIFY_RETRIES" ]; then
      sleep "$TOS_VERIFY_DELAY"
    fi
  done
  rm -f -- "$response_file"
  graceful_error "backend did not become healthy with the expected version on port $port"
}

graceful_verify_frontend() {
  local port="$1"
  [ "$port" = "$TOS_GRACEFUL_FRONTEND_FORMAL_PORT" ] || [ "$port" = "$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT" ] || {
    graceful_error "unapproved frontend verification port"
    return 1
  }

  local response_file status attempt
  response_file="$(graceful_mktemp_file)" || return 1
  for ((attempt = 1; attempt <= TOS_VERIFY_RETRIES; attempt += 1)); do
    status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
      --max-time 15 "http://127.0.0.1:${port}/")" || status=""
    if [ "$status" = "200" ] && python3 - "$response_file" <<'PY'
from pathlib import Path
import sys

try:
    source = Path(sys.argv[1]).read_text(encoding="utf-8")
except (OSError, UnicodeError):
    raise SystemExit(1)
if '<div id="app"' not in source and "<div id='app'" not in source:
    raise SystemExit(1)
PY
    then
      rm -f -- "$response_file"
      return 0
    fi
    if [ "$attempt" -lt "$TOS_VERIFY_RETRIES" ]; then
      sleep "$TOS_VERIFY_DELAY"
    fi
  done
  rm -f -- "$response_file"
  graceful_error "frontend did not become healthy on port $port"
}

graceful_verify_identity() {
  local port="$1"
  [ "$port" = "$TOS_GRACEFUL_IDENTITY_FORMAL_PORT" ] || [ "$port" = "$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT" ] || {
    graceful_error "unapproved identity verification port"
    return 1
  }

  local response_file status attempt
  response_file="$(graceful_mktemp_file)" || return 1
  for ((attempt = 1; attempt <= TOS_VERIFY_RETRIES; attempt += 1)); do
    status="$(curl --silent --show-error --output "$response_file" --write-out '%{http_code}' \
      --max-time 15 "http://127.0.0.1:${port}/actuator/health/readiness")" || status=""
    if [ "$status" = "200" ] && python3 - "$response_file" <<'PY'
import json
from pathlib import Path
import sys

try:
    payload = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
except (OSError, UnicodeError, json.JSONDecodeError):
    raise SystemExit(1)
if payload.get("status") != "UP":
    raise SystemExit(1)
PY
    then
      rm -f -- "$response_file"
      return 0
    fi
    if [ "$attempt" -lt "$TOS_VERIFY_RETRIES" ]; then
      sleep "$TOS_VERIFY_DELAY"
    fi
  done
  rm -f -- "$response_file"
  graceful_error "identity did not become ready on port $port"
}

graceful_switch_upstreams() {
  local backend_port="$1"
  local frontend_port="$2"
  local identity_port="$3"
  graceful_validate_port_triplet "$backend_port" "$frontend_port" "$identity_port" || return 1
  graceful_validate_active_upstream_file || return 1

  local scratch_dir candidate_file backup_file next_file restore_file
  scratch_dir="$(graceful_mktemp_dir)" || return 1
  candidate_file="$scratch_dir/active.conf"
  backup_file="$scratch_dir/previous.conf"
  next_file="${TOS_GRACEFUL_ACTIVE_UPSTREAM_FILE}.tos-next.$$"
  restore_file="${TOS_GRACEFUL_ACTIVE_UPSTREAM_FILE}.tos-restore.$$"
  if ! cp -- "$TOS_GRACEFUL_ACTIVE_UPSTREAM_FILE" "$backup_file" ||
    ! graceful_render_upstreams "$backend_port" "$frontend_port" "$identity_port" "$candidate_file"; then
    rm -rf -- "$scratch_dir"
    return 1
  fi

  if ! sudo install -m 0644 "$candidate_file" "$next_file" ||
    ! sudo mv -f -- "$next_file" "$TOS_GRACEFUL_ACTIVE_UPSTREAM_FILE"; then
    sudo rm -f -- "$next_file" >/dev/null 2>&1 || true
    rm -rf -- "$scratch_dir"
    return 1
  fi

  if ! sudo nginx -t; then
    sudo install -m 0644 "$backup_file" "$restore_file" || true
    sudo mv -f -- "$restore_file" "$TOS_GRACEFUL_ACTIVE_UPSTREAM_FILE" || true
    sudo nginx -t || true
    sudo rm -f -- "$next_file" "$restore_file" >/dev/null 2>&1 || true
    rm -rf -- "$scratch_dir"
    graceful_error "nginx validation failed; previous active upstream was restored"
    return 1
  fi

  if ! sudo systemctl reload nginx; then
    sudo install -m 0644 "$backup_file" "$restore_file" || true
    sudo mv -f -- "$restore_file" "$TOS_GRACEFUL_ACTIVE_UPSTREAM_FILE" || true
    sudo nginx -t || true
    sudo systemctl reload nginx || true
    sudo rm -f -- "$next_file" "$restore_file" >/dev/null 2>&1 || true
    rm -rf -- "$scratch_dir"
    graceful_error "nginx reload failed; previous active upstream was restored"
    return 1
  fi

  rm -rf -- "$scratch_dir"
  graceful_assert_active_ports "$backend_port" "$frontend_port" "$identity_port"
}

graceful_wait_for_drain() {
  local label="$1"
  local port="$2"
  case "$port" in
    "$TOS_GRACEFUL_BACKEND_FORMAL_PORT"|"$TOS_GRACEFUL_FRONTEND_FORMAL_PORT"|\
    "$TOS_GRACEFUL_BACKEND_CANDIDATE_PORT"|"$TOS_GRACEFUL_FRONTEND_CANDIDATE_PORT"|\
    "$TOS_GRACEFUL_IDENTITY_FORMAL_PORT"|"$TOS_GRACEFUL_IDENTITY_CANDIDATE_PORT") ;;
    *) graceful_error "unapproved drain port"; return 1 ;;
  esac
  [[ "$label" =~ ^[A-Za-z0-9._-]{1,64}$ ]] || {
    graceful_error "invalid drain label"
    return 1
  }

  local elapsed=0
  local connections
  while true; do
    connections="$(ss -Htn state established "( sport = :$port )")" || {
      graceful_error "failed to inspect established connections for $label"
      return 1
    }
    [ -n "$connections" ] || return 0
    if [ "$elapsed" -ge "$TOS_GRACEFUL_DRAIN_TIMEOUT_SECONDS" ]; then
      graceful_error "graceful drain timed out for $label"
      return 1
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done
}

graceful_write_state() {
  local phase="$1"
  local backend_port="$2"
  local frontend_port="$3"
  local identity_port="$4"
  local backend_container_id="$5"
  local frontend_container_id="$6"
  local identity_container_id="$7"
  local backend_image_id="$8"
  local frontend_image_id="$9"
  local identity_image_id="${10}"

  case "$phase" in
    candidates-ready|candidate-active|formal-replacing|formal-active|rollback-required) ;;
    *) graceful_error "invalid graceful deploy phase"; return 1 ;;
  esac
  graceful_validate_port_triplet "$backend_port" "$frontend_port" "$identity_port" || return 1
  graceful_is_container_id "$backend_container_id" || {
    graceful_error "invalid backend candidate container id"
    return 1
  }
  graceful_is_container_id "$frontend_container_id" || {
    graceful_error "invalid frontend candidate container id"
    return 1
  }
  graceful_is_container_id "$identity_container_id" || {
    graceful_error "invalid identity candidate container id"
    return 1
  }
  graceful_is_image_id "$backend_image_id" || {
    graceful_error "invalid backend candidate image id"
    return 1
  }
  graceful_is_image_id "$frontend_image_id" || {
    graceful_error "invalid frontend candidate image id"
    return 1
  }
  graceful_is_image_id "$identity_image_id" || {
    graceful_error "invalid identity candidate image id"
    return 1
  }

  local state_parent
  state_parent="$(dirname -- "$TOS_GRACEFUL_STATE_FILE")"
  mkdir -p -m 0700 "$state_parent" || return 1
  [ ! -L "$TOS_GRACEFUL_STATE_FILE" ] || {
    graceful_error "graceful state file must not be a symlink"
    return 1
  }

  python3 - "$TOS_GRACEFUL_STATE_FILE" "$TOS_GRACEFUL_DEPLOY_ID" "$phase" \
    "$backend_port" "$frontend_port" "$identity_port" \
    "$backend_container_id" "$frontend_container_id" "$identity_container_id" \
    "$backend_image_id" "$frontend_image_id" "$identity_image_id" <<'PY'
import json
import os
from pathlib import Path
import sys

target = Path(sys.argv[1])
payload = {
    "schema": 2,
    "deploy_id": sys.argv[2],
    "phase": sys.argv[3],
    "backend_port": int(sys.argv[4]),
    "frontend_port": int(sys.argv[5]),
    "identity_port": int(sys.argv[6]),
    "backend_container_id": sys.argv[7],
    "frontend_container_id": sys.argv[8],
    "identity_container_id": sys.argv[9],
    "backend_image_id": sys.argv[10],
    "frontend_image_id": sys.argv[11],
    "identity_image_id": sys.argv[12],
}
temporary = target.with_name(f".{target.name}.tmp.{os.getpid()}")
descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
try:
    with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(payload, handle, ensure_ascii=True, separators=(",", ":"))
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    os.chmod(temporary, 0o600)
    os.replace(temporary, target)
except BaseException:
    try:
        temporary.unlink()
    except FileNotFoundError:
        pass
    raise
PY
}

graceful_remove_candidates() {
  local backend_container_id="$1"
  local frontend_container_id="$2"
  local identity_container_id="$3"
  graceful_is_container_id "$backend_container_id" || {
    graceful_error "invalid backend candidate container id"
    return 1
  }
  graceful_is_container_id "$frontend_container_id" || {
    graceful_error "invalid frontend candidate container id"
    return 1
  }
  graceful_is_container_id "$identity_container_id" || {
    graceful_error "invalid identity candidate container id"
    return 1
  }
  sudo docker rm -f "$backend_container_id" >/dev/null
  sudo docker rm -f "$frontend_container_id" >/dev/null
  sudo docker rm -f "$identity_container_id" >/dev/null
}
