#!/usr/bin/env bash
set -Eeuo pipefail

# Beijing-only temporary HTTP edge. This script deliberately requires an
# explicit risk acknowledgement and keeps the unsafe settings isolated so a
# later TLS release can remove them without changing application code.
ROOT="${TOS_ROOT:-/home/tosadmin/TOS}"
SRC="${TOS_EDGE_SOURCE_ROOT:?TOS_EDGE_SOURCE_ROOT is required}"
PUBLIC_ORIGIN="${TOS_PUBLIC_ORIGIN:-http://218.240.184.58}"
INTERNAL_ORIGIN="${TOS_INTERNAL_ORIGIN:-http://172.16.8.13}"
RISK_ACK="${TOS_ACCEPT_INSECURE_HTTP_LOGIN_RISK:-}"
EXPECTED_USERS="${TOS_EXPECTED_IDENTITY_USER_COUNT:-}"
IDENTITY_OVERLAY="${TOS_IDENTITY_COMPOSE_FILE:-docker-compose.identity-staging.yml}"
IDENTITY_MINIO_OVERLAY="$SRC/deploy/tos-identity/docker-compose.identity-minio-shared.yml"
STAMP="${DEPLOY_ID:-$(date +%Y%m%d%H%M%S)}"

fail() {
  echo "Beijing integrated HTTP edge: $*" >&2
  exit 1
}

[ "$RISK_ACK" = "YES" ] || fail "set TOS_ACCEPT_INSECURE_HTTP_LOGIN_RISK=YES explicitly"
[ "$ROOT" = "/home/tosadmin/TOS" ] || fail "unexpected deployment root"
if [ -n "$EXPECTED_USERS" ]; then
  [[ "$EXPECTED_USERS" =~ ^[1-9][0-9]*$ ]] || fail "invalid expected identity user count"
fi

python3 - "$PUBLIC_ORIGIN" "$INTERNAL_ORIGIN" <<'PY'
import sys
from urllib.parse import urlsplit

expected = ("http://218.240.184.58", "http://172.16.8.13")
for value, required in zip(sys.argv[1:], expected, strict=True):
    parsed = urlsplit(value)
    if (
        value != required
        or parsed.scheme != "http"
        or parsed.hostname != urlsplit(required).hostname
        or parsed.port not in (None, 80)
        or parsed.path
        or parsed.query
        or parsed.fragment
        or parsed.username is not None
        or parsed.password is not None
    ):
        raise SystemExit(f"temporary Beijing origin must be exactly {required}")
PY

cd "$ROOT"
case "$IDENTITY_OVERLAY" in
  /*|*..*) fail "identity Compose overlay must be a safe relative path" ;;
esac
IDENTITY_OVERLAY="$ROOT/$IDENTITY_OVERLAY"
IDENTITY_ENV="$ROOT/private/tos-identity-staging.env"
FASTAPI_ENV="$ROOT/private/tos-fastapi-identity.env"
CLOUD_ENV="$ROOT/private/tos-cloudreve-sso.env"
CLOUD_ROOT=/home/tosadmin/cloudreve-deploy
CLOUD_DB="$CLOUD_ROOT/data/cloudreve.db"
CLOUD_UNIT="$(systemctl show cloudreve-tos --property=FragmentPath --value)"
NGINX_SITE="$(readlink -f /etc/nginx/sites-enabled/tos)"
BACKUP_ROOT="$ROOT/backups"
BACKUP="$BACKUP_ROOT/integrated-http-edge-$STAMP"

[ -d "$BACKUP_ROOT" ] && [ ! -L "$BACKUP_ROOT" ] || \
  fail "deployment backup root must be pre-created as a real directory"
[ "$(stat -c '%u:%g:%a' "$BACKUP_ROOT")" = "$(stat -c '%u:%g' "$ROOT"):700" ] || \
  fail "deployment backup root must match the deployment root owner and use mode 700"

for path in \
  "$IDENTITY_ENV" \
  "$IDENTITY_OVERLAY" \
  "$CLOUD_DB" \
  "$CLOUD_UNIT" \
  "$NGINX_SITE" \
  "$SRC/tms-identity-service/target/tms-identity-service-0.1.0-SNAPSHOT.jar" \
  "$SRC/tms-identity-service/Dockerfile.prebuilt" \
  "$SRC/tms-identity-service/.dockerignore" \
  "$SRC/deploy/tos-identity/docker-compose.identity-prebuilt.yml" \
  "$IDENTITY_MINIO_OVERLAY" \
  "$SRC/deploy/tos-identity/cloudreve-sso-bridge.service.example" \
  "$SRC/deploy/tos-identity/nginx-cloudreve-integrated.locations.conf" \
  "$SRC/deploy/tos-identity/nginx-identity.locations.conf" \
  "$SRC/deploy/tos-identity/nginx-identity-rate-limit.http.conf" \
  "$SRC/deploy/tos-identity/nginx-fastapi-auth.inc.conf" \
  "$SRC/scripts/local/cloudreve-local-proxy.mjs" \
  "$SRC/scripts/local/cloudreve-sso-bridge.mjs" \
  "$SRC/scripts/local/cloudreve-sso-provisioner.mjs" \
  "$SRC/scripts/local/cloudreve_sso_provisioner.py"; do
  [ -f "$path" ] || fail "missing required input: $path"
done
[ ! -L "$IDENTITY_ENV" ] || fail "identity environment must not be a symlink"
[ "$(stat -c '%a' "$IDENTITY_ENV")" = 600 ] || fail "identity environment must use mode 600"
[ "$(docker inspect --format '{{.State.Health.Status}}' tos-identity-mysql)" = healthy ] || fail "identity MySQL is not healthy"
[ "$(docker inspect --format '{{.State.Health.Status}}' tos-identity-redis)" = healthy ] || fail "identity Redis is not healthy"
if [ -z "$EXPECTED_USERS" ]; then
  EXPECTED_USERS="$(docker exec tos-identity-mysql sh -lc 'mysql -N -B -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE" -e "SELECT COUNT(*) FROM iam_user"')"
  [[ "$EXPECTED_USERS" =~ ^[1-9][0-9]*$ ]] || fail "identity account count is empty or invalid"
fi
systemctl is-active --quiet cloudreve-tos || fail "raw Cloudreve is not active"

bridge_was_active=0
if systemctl is-active --quiet tos-cloudreve-sso 2>/dev/null; then
  bridge_was_active=1
fi
bridge_was_enabled=0
if systemctl is-enabled --quiet tos-cloudreve-sso 2>/dev/null; then
  bridge_was_enabled=1
fi

install -d -o root -g root -m 700 "$BACKUP"
cp -a -- "$IDENTITY_ENV" "$BACKUP/tos-identity-staging.env"
cp -a -- "$CLOUD_UNIT" "$BACKUP/cloudreve-tos.service"
cp -a -- "$NGINX_SITE" "$BACKUP/nginx-tos.conf"
if [ -f /etc/nginx/snippets/cloudreve-tos.conf ]; then
  cp -a -- /etc/nginx/snippets/cloudreve-tos.conf "$BACKUP/cloudreve-tos.conf"
fi
for optional in \
  "$CLOUD_ENV" \
  "$FASTAPI_ENV" \
  /etc/systemd/system/tos-cloudreve-sso.service \
  /etc/nginx/snippets/tos-identity-edge.conf \
  /etc/nginx/snippets/tos-cloudreve-integrated.conf \
  /etc/nginx/snippets/tos-private-identity-variables.conf \
  /etc/nginx/conf.d/tos-identity-rate-limit.conf; do
  if [ -f "$optional" ]; then
    cp -a -- "$optional" "$BACKUP/$(basename "$optional")"
  else
    touch "$BACKUP/.absent-$(basename "$optional")"
  fi
done
if [ -d "$ROOT/services/cloudreve-sso" ]; then
  cp -a -- "$ROOT/services/cloudreve-sso" "$BACKUP/cloudreve-sso-service-files"
else
  touch "$BACKUP/.absent-cloudreve-sso-service-files"
fi
python3 - "$CLOUD_DB" "$BACKUP/cloudreve.db" <<'PY'
import pathlib
import sqlite3
import sys

source = pathlib.Path(sys.argv[1])
target = pathlib.Path(sys.argv[2])
with sqlite3.connect(f"file:{source}?mode=ro", uri=True) as reader:
    with sqlite3.connect(target) as writer:
        reader.backup(writer)
with sqlite3.connect(f"file:{target}?mode=ro", uri=True) as check:
    if check.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
        raise SystemExit("Cloudreve backup integrity check failed")
PY

rollback() {
  status=$?
  trap - ERR
  set +e
  systemctl stop tos-cloudreve-sso >/dev/null 2>&1
  cp -a -- "$BACKUP/cloudreve-tos.service" "$CLOUD_UNIT"
  systemctl daemon-reload
  systemctl restart cloudreve-tos
  cp -a -- "$BACKUP/tos-identity-staging.env" "$IDENTITY_ENV"
  for pair in \
    "tos-cloudreve-sso.env:$CLOUD_ENV" \
    "tos-fastapi-identity.env:$FASTAPI_ENV" \
    "tos-cloudreve-sso.service:/etc/systemd/system/tos-cloudreve-sso.service" \
    "tos-identity-edge.conf:/etc/nginx/snippets/tos-identity-edge.conf" \
    "tos-cloudreve-integrated.conf:/etc/nginx/snippets/tos-cloudreve-integrated.conf" \
    "tos-private-identity-variables.conf:/etc/nginx/snippets/tos-private-identity-variables.conf" \
    "tos-identity-rate-limit.conf:/etc/nginx/conf.d/tos-identity-rate-limit.conf"; do
    source_name="${pair%%:*}"
    target_name="${pair#*:}"
    if [ -f "$BACKUP/$source_name" ]; then
      cp -a -- "$BACKUP/$source_name" "$target_name"
    elif [ -f "$BACKUP/.absent-$source_name" ]; then
      rm -f -- "$target_name"
    fi
  done
  if [ -d "$BACKUP/cloudreve-sso-service-files" ]; then
    rm -rf -- "$ROOT/services/cloudreve-sso"
    cp -a -- "$BACKUP/cloudreve-sso-service-files" "$ROOT/services/cloudreve-sso"
  elif [ -f "$BACKUP/.absent-cloudreve-sso-service-files" ]; then
    rm -rf -- "$ROOT/services/cloudreve-sso"
  fi
  systemctl daemon-reload
  docker compose -f docker-compose.tos.yml -f "$IDENTITY_OVERLAY" -f "$IDENTITY_MINIO_OVERLAY" up -d --no-deps --force-recreate tos-identity >/dev/null 2>&1
  cp -a -- "$BACKUP/nginx-tos.conf" "$NGINX_SITE"
  if [ -f "$BACKUP/cloudreve-tos.conf" ]; then
    cp -a -- "$BACKUP/cloudreve-tos.conf" /etc/nginx/snippets/cloudreve-tos.conf
  fi
  nginx -t >/dev/null 2>&1 && systemctl reload nginx
  if [ "$bridge_was_active" = 1 ]; then
    systemctl start tos-cloudreve-sso >/dev/null 2>&1
  fi
  if [ "$bridge_was_enabled" = 0 ]; then
    systemctl disable tos-cloudreve-sso >/dev/null 2>&1
  fi
  exit "$status"
}
trap rollback ERR

install -d -o root -g tosadmin -m 750 "$ROOT/services"
install -d -o root -g tosadmin -m 750 "$ROOT/services/cloudreve-sso"
for name in \
  cloudreve-local-proxy.mjs \
  cloudreve-sso-bridge.mjs \
  cloudreve-sso-provisioner.mjs \
  cloudreve_sso_provisioner.py; do
  install -o root -g tosadmin -m 640 "$SRC/scripts/local/$name" "$ROOT/services/cloudreve-sso/$name"
done
quota_result="$(
  printf '%s' '{"operation":"initialize_default_user_quota"}' \
    | TOS_CLOUDREVE_DB_PATH="$CLOUD_DB" /usr/bin/python3 \
      "$ROOT/services/cloudreve-sso/cloudreve_sso_provisioner.py"
)"
python3 - "$quota_result" <<'PY'
import json
import sys

payload = json.loads(sys.argv[1])
if payload.get("status") not in {"configured", "exists"}:
    raise SystemExit("Cloudreve default user quota initialization failed")
PY

python3 - "$IDENTITY_ENV" "$CLOUD_ENV" "$FASTAPI_ENV" "$PUBLIC_ORIGIN" "$INTERNAL_ORIGIN" <<'PY'
import os
import pathlib
import secrets
import sys
import tempfile


def read_env(path):
    values = {}
    if path.exists():
        for raw in path.read_text(encoding="utf-8-sig").splitlines():
            line = raw.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                values[key] = value
    return values


def atomic_write(path, content):
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temporary, 0o600)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def update_env_preserving_unknown(path, updates):
    lines = path.read_text(encoding="utf-8-sig").splitlines() if path.exists() else []
    result = []
    seen = set()
    for raw in lines:
        stripped = raw.lstrip()
        key = stripped.split("=", 1)[0].strip() if "=" in stripped and not stripped.startswith("#") else ""
        if key in updates:
            if key in seen:
                raise SystemExit(f"Duplicate environment key: {key}")
            result.append(f"{key}={updates[key]}")
            seen.add(key)
        else:
            result.append(raw)
    if result and result[-1] != "":
        result.append("")
    for key, value in updates.items():
        if key not in seen:
            result.append(f"{key}={value}")
    atomic_write(path, "\n".join(result).rstrip("\n") + "\n")


identity_path = pathlib.Path(sys.argv[1])
cloud_path = pathlib.Path(sys.argv[2])
fastapi_path = pathlib.Path(sys.argv[3])
origin = sys.argv[4]
internal_origin = sys.argv[5]
identity = read_env(identity_path)
cloud_existing = read_env(cloud_path)
fastapi_existing = read_env(fastapi_path)
service_secret = identity.get("TOS_IDENTITY_CLOUD_SSO_SECRET", "")
if len(service_secret) < 32:
    raise SystemExit("Identity Cloud SSO secret is missing")

account_secret = cloud_existing.get("TOS_CLOUDREVE_ACCOUNT_SECRET") or secrets.token_urlsafe(48)
proxy_secret = fastapi_existing.get("TOS_FASTAPI_PROXY_SECRET") or secrets.token_urlsafe(48)
atomic_write(cloud_path, "\n".join([
    "TOS_CLOUDREVE_PROXY_HOST=127.0.0.1",
    "TOS_CLOUDREVE_PROXY_PORT=15212",
    "TOS_CLOUDREVE_UPSTREAM_HOST=127.0.0.1",
    "TOS_CLOUDREVE_UPSTREAM_PORT=15213",
    f"TOS_PORTAL_URL={origin}/tos/",
    f"TOS_CLOUD_SSO_SECRET={service_secret}",
    "TOS_CLOUD_GROUP_API_URL=http://127.0.0.1:18088/api/v1/internal/cloud-drive/groups",
    f"TOS_CLOUDREVE_ACCOUNT_SECRET={account_secret}",
    "TOS_IDENTITY_INTERNAL_URL=http://127.0.0.1:18088",
    "TOS_CLOUDREVE_SECURE_COOKIE=false",
    "TOS_CLOUDREVE_DB_PATH=/home/tosadmin/cloudreve-deploy/data/cloudreve.db",
    "TOS_CLOUDREVE_PROVISIONER_SCRIPT=/home/tosadmin/TOS/services/cloudreve-sso/cloudreve_sso_provisioner.py",
    "TOS_CLOUDREVE_PYTHON=/usr/bin/python3",
    "TOS_CLOUDREVE_MANAGE_LOCAL_RUNTIME=false",
]) + "\n")
update_env_preserving_unknown(fastapi_path, {
    "TOS_FASTAPI_IDENTITY_MODE": "server",
    "TOS_FASTAPI_PROXY_SECRET": proxy_secret,
})

updates = {
    "TOS_IDENTITY_PORTAL_URL": f"{origin}/tos/",
    "TOS_IDENTITY_CLOUD_DRIVE_URL": f"{origin}/tos/cloudreve/",
    "TOS_IDENTITY_SESSION_COOKIE_NAME": "TOS_SESSION",
    "TOS_IDENTITY_SECURE_COOKIE": "false",
    "TOS_IDENTITY_CORS_ALLOWED_ORIGINS": f"{origin},{internal_origin}",
    "TOS_IDENTITY_ALLOW_SAME_ORIGIN_CLOUD_DRIVE": "true",
    "TOS_IDENTITY_ALLOW_INSECURE_TRUSTED_HTTP": "true",
}
lines = identity_path.read_text(encoding="utf-8-sig").splitlines()
result, seen = [], set()
for line in lines:
    key = line.split("=", 1)[0] if "=" in line and not line.lstrip().startswith("#") else ""
    if key in updates:
        if key not in seen:
            result.append(f"{key}={updates[key]}")
            seen.add(key)
    else:
        result.append(line)
for key, value in updates.items():
    if key not in seen:
        result.append(f"{key}={value}")
atomic_write(identity_path, "\n".join(result) + "\n")
PY
chown root:root "$IDENTITY_ENV" "$CLOUD_ENV" "$FASTAPI_ENV"
chmod 600 "$IDENTITY_ENV" "$CLOUD_ENV" "$FASTAPI_ENV"

gateway_secret="$(sed -n 's/^TOS_IDENTITY_GATEWAY_SECRET=//p' "$IDENTITY_ENV" | head -n 1)"
proxy_secret="$(sed -n 's/^TOS_FASTAPI_PROXY_SECRET=//p' "$FASTAPI_ENV" | head -n 1)"
[ "${#gateway_secret}" -ge 32 ] || fail "identity gateway secret is missing"
[ "${#proxy_secret}" -ge 32 ] || fail "FastAPI proxy secret is missing"

install -o root -g root -m 600 "$SRC/deploy/tos-identity/nginx-identity.locations.conf" /etc/nginx/snippets/tos-identity-edge.conf
sed -i "s/__TOS_IDENTITY_GATEWAY_SECRET__/$gateway_secret/g" /etc/nginx/snippets/tos-identity-edge.conf
! grep -q '__TOS_IDENTITY_GATEWAY_SECRET__' /etc/nginx/snippets/tos-identity-edge.conf
install -o root -g root -m 644 "$SRC/deploy/tos-identity/nginx-cloudreve-integrated.locations.conf" /etc/nginx/snippets/tos-cloudreve-integrated.conf
install -o root -g root -m 644 "$SRC/deploy/tos-identity/nginx-identity-rate-limit.http.conf" /etc/nginx/conf.d/tos-identity-rate-limit.conf
printf 'set $tos_fastapi_proxy_secret "%s";\n' "$proxy_secret" > /etc/nginx/snippets/tos-private-identity-variables.conf
chmod 600 /etc/nginx/snippets/tos-private-identity-variables.conf

python3 - "$NGINX_SITE" "$SRC/deploy/tos-identity/nginx-fastapi-auth.inc.conf" <<'PY'
import os
import pathlib
import sys
import tempfile

site = pathlib.Path(sys.argv[1])
auth = pathlib.Path(sys.argv[2]).read_text(encoding="utf-8").strip()
text = site.read_text(encoding="utf-8")
old_include = "    include /etc/nginx/snippets/cloudreve-tos.conf;"
new_includes = (
    "    include /etc/nginx/snippets/tos-private-identity-variables.conf;\n"
    "    include /etc/nginx/snippets/tos-identity-edge.conf;\n"
    "    include /etc/nginx/snippets/tos-cloudreve-integrated.conf;"
)
if old_include in text:
    text = text.replace(old_include, new_includes, 1)
elif "include /etc/nginx/snippets/tos-identity-edge.conf;" not in text:
    raise SystemExit("Expected Cloudreve or identity include was not found")


def inject(header):
    global text
    start = text.find(header)
    if start < 0:
        raise SystemExit(f"Missing Nginx location: {header}")
    body_start = text.find("{", start) + 1
    depth, end = 1, body_start
    while end < len(text) and depth:
        if text[end] == "{":
            depth += 1
        elif text[end] == "}":
            depth -= 1
        end += 1
    block = text[start:end]
    insertion = "\n        # BEGIN TOS JAVA AUTH\n" + "\n".join(
        "        " + line if line else "" for line in auth.splitlines()
    ) + "\n        # END TOS JAVA AUTH\n"
    begin_marker = "# BEGIN TOS JAVA AUTH"
    end_marker = "# END TOS JAVA AUTH"
    marker_start = block.find(begin_marker)
    if marker_start < 0:
        text = text[:body_start] + insertion + text[body_start:]
        return

    marker_end = block.find(end_marker, marker_start)
    if marker_end < 0:
        raise SystemExit(f"Incomplete TOS Java auth markers in Nginx location: {header}")
    line_start = block.rfind("\n", 0, marker_start)
    line_end = block.find("\n", marker_end + len(end_marker))
    if line_start < 0:
        raise SystemExit(f"Invalid TOS Java auth marker position in Nginx location: {header}")
    if line_end < 0:
        line_end = len(block)
    text = text[:start + line_start] + insertion + text[start + line_end:]


inject("    location /tos/desktop-api/api/ {")
inject("    location /tos/api/ {")
descriptor, temporary = tempfile.mkstemp(prefix=f".{site.name}.", dir=site.parent)
try:
    with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
        handle.flush()
        os.fsync(handle.fileno())
    os.chmod(temporary, 0o644)
    os.replace(temporary, site)
finally:
    if os.path.exists(temporary):
        os.unlink(temporary)
PY

python3 - "$CLOUD_UNIT" "$CLOUD_ENV" <<'PY'
import os
import pathlib
import sys
import tempfile

path = pathlib.Path(sys.argv[1])
cloud_env_path = pathlib.Path(sys.argv[2])
text = path.read_text(encoding="utf-8")
old = "Environment=CR_CONF_System__Listen=127.0.0.1:15212"
new = "Environment=CR_CONF_System__Listen=127.0.0.1:15213"
if old in text:
    text = text.replace(old, new, 1)
elif new not in text:
    raise SystemExit("Cloudreve listen override was not found")

# The customized Cloudreve binary resolves TOS shared groups directly through
# Identity. Reuse the root-only bridge environment so the service secret has a
# single source of truth and never appears in the unit file or Git.
environment_file = f"EnvironmentFile=-{cloud_env_path}"
if environment_file not in text:
    service_marker = "[Service]"
    service_start = text.find(service_marker)
    if service_start < 0:
        raise SystemExit("Cloudreve service section was not found")
    service_line_end = text.find("\n", service_start)
    if service_line_end < 0:
        raise SystemExit("Cloudreve service section is malformed")
    text = text[:service_line_end + 1] + environment_file + "\n" + text[service_line_end + 1:]
descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
try:
    with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
        handle.flush()
        os.fsync(handle.fileno())
    os.chmod(temporary, 0o644)
    os.replace(temporary, path)
finally:
    if os.path.exists(temporary):
        os.unlink(temporary)
PY

mkdir -p tms-identity-service/target
install -o tosadmin -g tosadmin -m 644 "$SRC/tms-identity-service/target/tms-identity-service-0.1.0-SNAPSHOT.jar" tms-identity-service/target/tms-identity-service-0.1.0-SNAPSHOT.jar
install -o tosadmin -g tosadmin -m 644 "$SRC/tms-identity-service/Dockerfile.prebuilt" tms-identity-service/Dockerfile.prebuilt
install -o tosadmin -g tosadmin -m 644 "$SRC/tms-identity-service/.dockerignore" tms-identity-service/.dockerignore
install -o root -g root -m 644 "$SRC/deploy/tos-identity/cloudreve-sso-bridge.service.example" /etc/systemd/system/tos-cloudreve-sso.service
systemctl daemon-reload

docker compose \
  -f docker-compose.tos.yml \
  -f "$IDENTITY_OVERLAY" \
  -f "$SRC/deploy/tos-identity/docker-compose.identity-prebuilt.yml" \
  -f "$IDENTITY_MINIO_OVERLAY" \
  build tos-identity
docker compose \
  -f docker-compose.tos.yml \
  -f "$IDENTITY_OVERLAY" \
  -f "$SRC/deploy/tos-identity/docker-compose.identity-prebuilt.yml" \
  -f "$IDENTITY_MINIO_OVERLAY" \
  up -d --no-deps --force-recreate tos-identity
for attempt in $(seq 1 90); do
  status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' tos-identity)"
  [ "$status" = healthy ] && break
  [ "$status" != unhealthy ] || fail "identity container became unhealthy"
  sleep 2
done
[ "$(docker inspect --format '{{.State.Health.Status}}' tos-identity)" = healthy ]
docker network inspect automation-stack_default >/dev/null
docker inspect minio | python3 -c '
import json,sys
networks=json.load(sys.stdin)[0]["NetworkSettings"]["Networks"]
assert "automation-stack_default" in networks
'
docker inspect tos-identity | python3 -c '
import json,sys
networks=json.load(sys.stdin)[0]["NetworkSettings"]["Networks"]
assert "automation-stack_default" in networks and "tos_default" in networks
'
docker exec tos-identity sh -lc 'wget -q -O /dev/null -T 8 "$TOS_IDENTITY_MINIO_ENDPOINT/minio/health/live"'
actual_users="$(docker exec tos-identity-mysql sh -lc 'mysql -N -B -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE" -e "SELECT COUNT(*) FROM iam_user"')"
[ "$actual_users" = "$EXPECTED_USERS" ] || fail "identity account count changed"

systemctl restart cloudreve-tos
for attempt in $(seq 1 60); do
  curl -fsS --max-time 5 http://127.0.0.1:15213/api/v4/site/ping >/dev/null && break
  sleep 1
done
curl -fsS --max-time 5 http://127.0.0.1:15213/api/v4/site/ping >/dev/null
cloudreve_pid="$(systemctl show cloudreve-tos --property=MainPID --value)"
[[ "$cloudreve_pid" =~ ^[1-9][0-9]*$ ]] || fail "Cloudreve main PID is invalid"
runtime_group_api="$(tr '\0' '\n' < "/proc/$cloudreve_pid/environ" | sed -n 's/^TOS_CLOUD_GROUP_API_URL=//p')"
runtime_group_secret="$(tr '\0' '\n' < "/proc/$cloudreve_pid/environ" | sed -n 's/^TOS_CLOUD_SSO_SECRET=//p')"
expected_group_api="$(sed -n 's/^TOS_CLOUD_GROUP_API_URL=//p' "$CLOUD_ENV" | head -n 1)"
expected_group_secret="$(sed -n 's/^TOS_CLOUD_SSO_SECRET=//p' "$CLOUD_ENV" | head -n 1)"
[ "$runtime_group_api" = "$expected_group_api" ] || fail "Cloudreve shared-group API is not active"
[ "${#runtime_group_secret}" -ge 32 ] || fail "Cloudreve shared-group secret is missing"
[ "$runtime_group_secret" = "$expected_group_secret" ] || fail "Cloudreve shared-group secret does not match Identity"
unset runtime_group_secret expected_group_secret
systemctl enable --now tos-cloudreve-sso >/dev/null
for attempt in $(seq 1 60); do
  curl -fsS --max-time 5 http://127.0.0.1:15212/healthz >/dev/null && break
  sleep 1
done
curl -fsS --max-time 5 http://127.0.0.1:15212/healthz >/dev/null

nginx -t
nginx -T > "$BACKUP/nginx-expanded.conf" 2>&1
grep -Fq 'location ^~ /tos/identity-api/' "$BACKUP/nginx-expanded.conf"
grep -Fq 'location ^~ /tos/cloudreve/' "$BACKUP/nginx-expanded.conf"
systemctl reload nginx

portal_status=000
identity_status=000
cloud_status=000
login_write_status=000
for attempt in $(seq 1 30); do
  portal_status="$(curl -sS --max-time 15 -H 'Host: 218.240.184.58' -o "$BACKUP/portal.html" -w '%{http_code}' http://127.0.0.1/tos/)"
  identity_status="$(curl -sS --max-time 15 -H 'Host: 218.240.184.58' -o "$BACKUP/identity.json" -w '%{http_code}' http://127.0.0.1/tos/identity-api/api/v1/auth/capabilities)"
  cloud_status="$(curl -sS --max-time 15 -H 'Host: 218.240.184.58' -o "$BACKUP/cloud.json" -w '%{http_code}' http://127.0.0.1/tos/cloudreve/api/v4/site/ping)"
  login_write_status="$(curl -sS --max-time 15 -H 'Host: 218.240.184.58' -H 'Content-Type: application/json' -d '{}' -o "$BACKUP/login-write.json" -w '%{http_code}' http://127.0.0.1/tos/identity-api/api/v1/auth/login)"
  if [ "$portal_status" = 200 ] \
    && [ "$identity_status" = 200 ] \
    && [ "$cloud_status" = 200 ] \
    && [ "$login_write_status" = 403 ] \
    && grep -q '"registrationEnabled"' "$BACKUP/identity.json" \
    && grep -q '"code":0' "$BACKUP/cloud.json" \
    && grep -q '"errorCode":"CSRF_TOKEN_INVALID"' "$BACKUP/login-write.json"; then
    break
  fi
  sleep 1
done
[ "$portal_status" = 200 ]
[ "$identity_status" = 200 ]
[ "$cloud_status" = 200 ]
[ "$login_write_status" = 403 ]
! grep -Eiq '<html|405 Not Allowed|authelia' "$BACKUP/login-write.json"
backend_unauth="$(curl -sS --max-time 15 -H 'Host: 218.240.184.58' -o "$BACKUP/automation-modules.json" -w '%{http_code}' http://127.0.0.1/tos/desktop-api/api/system/config/automation-modules)"
[ "$backend_unauth" = 200 ]
grep -q '"modules"' "$BACKUP/automation-modules.json"
backend_manifest_write="$(curl -sS --max-time 15 -X POST -H 'Host: 218.240.184.58' -o /dev/null -w '%{http_code}' http://127.0.0.1/tos/desktop-api/api/system/config/automation-modules)"
[ "$backend_manifest_write" = 403 ]
checkpoint_without_capability="$(curl -sS --max-time 15 -X POST \
  -H 'Host: 218.240.184.58' \
  -H 'Content-Type: application/json' \
  --data '{}' \
  -o /dev/null \
  -w '%{http_code}' \
  http://127.0.0.1/tos/desktop-api/api/automation-executor/shipping-automation/batches/acceptance-probe/checkpoint)"
[ "$checkpoint_without_capability" = 401 ]

trap - ERR
printf 'BACKUP\t%s\n' "$BACKUP"
printf 'IDENTITY_USERS\t%s\n' "$actual_users"
printf 'PORTAL_HTTP\t%s\n' "$portal_status"
printf 'IDENTITY_HTTP\t%s\n' "$identity_status"
printf 'IDENTITY_LOGIN_POST\t%s\n' "$login_write_status"
printf 'CLOUDREVE_HTTP\t%s\n' "$cloud_status"
printf 'BACKEND_UNAUTH\t%s\n' "$backend_unauth"
printf 'BACKEND_MANIFEST_WRITE\t%s\n' "$backend_manifest_write"
