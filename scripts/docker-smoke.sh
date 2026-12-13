#!/usr/bin/env bash
# End-to-end smoke test of the Docker Compose stack (no authentication: ADR-0006).
#
# Builds and starts the stack as an isolated Compose project, drives it ONLY through the web proxy
# on 127.0.0.1, checks the local access guard, a real build to PDF, the failing build diagnostics,
# the isolation of the containers and a backup/restore round trip, prints a summary table and
# exits non-zero on any failure.
#
# Usage:   scripts/docker-smoke.sh
# Needs:   docker (Compose v2), curl, python3 (standard library only). No TeX Live on the host.
# Env:     SMOKE_PROJECT        Compose project name (default latexws-smoke). Only this project is
#                               ever started, stopped or deleted (down -v at exit).
#          WEB_PORT             host port on 127.0.0.1 (default 18080)
#          SMOKE_BUILD_TIMEOUT  seconds to wait for each LaTeX build (default 300)
#
# Everything the script creates (temporary workspace, Compose project, its volumes) is removed on
# exit, also on failure or Ctrl-C. Images stay in the local cache (latexws-*:local).

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT="${SMOKE_PROJECT:-latexws-smoke}"
WEB_PORT="${WEB_PORT:-18080}"
BUILD_TIMEOUT="${SMOKE_BUILD_TIMEOUT:-300}"
BASE="http://127.0.0.1:${WEB_PORT}"
ORIGIN="$BASE"

RESULTS=""   # one line per assertion: STATUS<TAB>name<TAB>detail
FAILURES=0
CHECKS=0
STACK_STARTED=0
TMP=""
T_START=$SECONDS
T_UP=0
T_FIRST_PDF=0
T_BUILD_THESIS=0

log() { printf '[smoke] %s\n' "$*" >&2; }
die() { printf '[smoke] FATAL: %s\n' "$*" >&2; exit 2; }

# ---------------------------------------------------------------------------------------------
# Preflight
# ---------------------------------------------------------------------------------------------
for tool in docker curl python3; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool is required but not on PATH"
done
docker compose version >/dev/null 2>&1 || die "docker compose (v2) is required"
docker info >/dev/null 2>&1 || die "the Docker daemon is not reachable"
case "$PROJECT" in
  [a-z0-9]*) ;;
  *) die "SMOKE_PROJECT must start with a lowercase letter or digit" ;;
esac
case "$PROJECT" in
  *[!a-z0-9_-]*) die "SMOKE_PROJECT may only contain a-z 0-9 _ -" ;;
esac
case "$WEB_PORT" in
  '' | *[!0-9]*) die "WEB_PORT must be a number" ;;
esac
{ [ "$WEB_PORT" -ge 1024 ] && [ "$WEB_PORT" -le 65535 ]; } || die "WEB_PORT must be 1024-65535"

dc() {
  docker compose -p "$PROJECT" -f "$ROOT/compose.yaml" --project-directory "$ROOT" "$@"
}

project_resources() {
  # Containers and volumes that carry this project's Compose label (running or stopped).
  {
    docker ps -aq --filter "label=com.docker.compose.project=$PROJECT"
    docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT"
  } 2>/dev/null || true
}

# A project name other than the dedicated smoke one must not already exist: this script ends with
# `down -v`, which must never remove somebody's real stack (the default Compose name is "latexws").
case "$PROJECT" in
  latexws-smoke*) ;;
  *)
    if [ -n "$(project_resources)" ]; then
      die "Compose project '$PROJECT' already has containers or volumes; refusing to reuse and delete it (use a name starting with latexws-smoke)"
    fi
    ;;
esac

port_free() {
  python3 -I - "$WEB_PORT" <<'PY'
import socket, sys
s = socket.socket()
try:
    s.bind(("127.0.0.1", int(sys.argv[1])))
except OSError:
    sys.exit(1)
finally:
    s.close()
PY
}

# ---------------------------------------------------------------------------------------------
# Result bookkeeping
# ---------------------------------------------------------------------------------------------
record() { # status name detail
  CHECKS=$((CHECKS + 1))
  if [ "$1" = FAIL ]; then FAILURES=$((FAILURES + 1)); fi
  RESULTS="${RESULTS}$1	$2	$3
"
  if [ "$1" = FAIL ]; then log "FAIL  $2 ($3)"; else log "ok    $2"; fi
}
pass() { record PASS "$1" "${2:-}"; }
fail() { record FAIL "$1" "${2:-}"; }
expect_eq() { # name expected actual
  if [ "$2" = "$3" ]; then pass "$1" "$3"; else fail "$1" "expected '$2', got '$3'"; fi
}

print_summary() {
  local rc=${1:-0} n=0 status name detail
  echo
  echo "Docker smoke test: project=$PROJECT url=$BASE"
  printf '%-3s %-5s %-64s %s\n' "#" "" "CHECK" "DETAIL"
  printf '%-3s %-5s %-64s %s\n' "--" "-----" "----------------------------------------------------------------" "------"
  while IFS="	" read -r status name detail; do
    [ -n "$status" ] || continue
    n=$((n + 1))
    printf '%-3s %-5s %-64s %s\n' "$n" "$status" "$name" "$detail"
  done <<EOF
$RESULTS
EOF
  echo
  if [ "$STACK_STARTED" -eq 1 ]; then
    echo "Timings: build+up ${T_UP}s, thesis build ${T_BUILD_THESIS}s, request to first PDF ${T_FIRST_PDF}s, total $((SECONDS - T_START))s"
    echo "Images:"
    docker image ls --format '{{.Repository}}:{{.Tag}}  {{.Size}}' 2>/dev/null \
      | { grep -E '^latexws-(web|api|worker):local' || true; } | sed 's/^/  /' 
  fi
  if [ "$FAILURES" -eq 0 ] && [ "$CHECKS" -gt 0 ] && [ "$rc" -eq 0 ]; then
    echo "RESULT: PASS ($CHECKS checks)"
  elif [ "$FAILURES" -eq 0 ]; then
    echo "RESULT: FAIL (aborted with exit status $rc after $CHECKS checks)"
  else
    echo "RESULT: FAIL ($FAILURES of $CHECKS checks failed)"
  fi
}

# ---------------------------------------------------------------------------------------------
# Cleanup: always runs, touches only the project $PROJECT and our own temporary directory.
# ---------------------------------------------------------------------------------------------
cleanup() {
  local rc=$?
  set +e
  trap - EXIT INT TERM
  if [ "$STACK_STARTED" -eq 1 ] && { [ "$rc" -ne 0 ] || [ "$FAILURES" -gt 0 ]; }; then
    log "service logs (last lines) for diagnosis:"
    dc logs --no-color --tail=40 2>&1 | sed 's/^/    /' >&2
  fi
  if [ -n "$TMP" ]; then
    if [ "$STACK_STARTED" -eq 1 ]; then
      # Files created by the API (uid 10001) must be removable by the host user on Linux.
      dc exec -T api chmod -R a+rwX /workspace >/dev/null 2>&1
    fi
    log "tearing down project $PROJECT (down -v)"
    dc down -v --remove-orphans >/dev/null 2>&1 || log "warning: docker compose down failed"
    rm -rf "$TMP" 2>/dev/null || log "warning: could not remove $TMP"
  fi
  print_summary "$rc"
  if [ "$rc" -eq 0 ] && [ "$FAILURES" -gt 0 ]; then rc=1; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# ---------------------------------------------------------------------------------------------
# HTTP helpers (curl). Default requests look like the SPA's: app Origin + Sec-Fetch-Site.
# ---------------------------------------------------------------------------------------------
BROWSER=(-H "Origin: $ORIGIN" -H "Sec-Fetch-Site: same-origin")
HTTP_CODE=""
BODY=/dev/null
HDRS=/dev/null

http() { # method path [curl args...]  -> HTTP_CODE, $BODY, $HDRS
  local method=$1 path=$2
  shift 2
  HTTP_CODE=$(curl -sS -o "$BODY" -D "$HDRS" -w '%{http_code}' --max-time 60 \
    -X "$method" "$@" "$BASE$path" 2>/dev/null) || HTTP_CODE=000
}

api() { # method path [json-body]  (browser-like headers, JSON content type)
  local method=$1 path=$2
  if [ $# -ge 3 ]; then
    http "$method" "$path" "${BROWSER[@]}" -H 'Content-Type: application/json' --data "$3"
  else
    http "$method" "$path" "${BROWSER[@]}" -H 'Content-Type: application/json'
  fi
}

jget() { # file dotted.path  -> value ("" when missing)
  python3 -I -c '
import json, sys
try:
    d = json.load(open(sys.argv[1]))
    for k in sys.argv[2].split("."):
        d = d[int(k)] if isinstance(d, list) else d[k]
    print("" if d is None else d)
except Exception:
    pass
' "$1" "$2" 2>/dev/null || true
}

hdr() { # header-name -> last value from $HDRS
  { grep -i "^$1:" "$HDRS" 2>/dev/null || true; } | tail -1 | cut -d: -f2- | tr -d '\r' | sed 's/^ *//'
}

# Minimal RFC 6455 client over a raw socket (no dependencies): handshake with the given Origin
# (empty = none) and, on 101, send a masked subscribe frame and read the first reply frame.
ws_probe() { # path origin  -> "<status> <first-frame-text>"
  python3 -I - "127.0.0.1" "$WEB_PORT" "$1" "$2" <<'PY'
import base64, os, socket, struct, sys

host, port, path, origin = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]
key = base64.b64encode(os.urandom(16)).decode()
lines = [
    f"GET {path} HTTP/1.1",
    f"Host: {host}:{port}",
    "Upgrade: websocket",
    "Connection: Upgrade",
    f"Sec-WebSocket-Key: {key}",
    "Sec-WebSocket-Version: 13",
]
if origin:
    lines.append(f"Origin: {origin}")
s = socket.create_connection((host, port), timeout=10)
s.sendall(("\r\n".join(lines) + "\r\n\r\n").encode())
buf = b""
while b"\r\n\r\n" not in buf:
    chunk = s.recv(4096)
    if not chunk:
        break
    buf += chunk
head, _, rest = buf.partition(b"\r\n\r\n")
parts = head.split(b"\r\n", 1)[0].decode(errors="replace").split(" ")
code = parts[1] if len(parts) > 1 else "0"
text = ""
if code == "101":
    payload = b'{"type":"subscribe"}'
    mask = os.urandom(4)
    masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    s.sendall(bytes([0x81, 0x80 | len(payload)]) + mask + masked)
    data = rest
    while len(data) < 2:
        data += s.recv(4096)
    length = data[1] & 0x7F
    off = 2
    if length == 126:
        while len(data) < 4:
            data += s.recv(4096)
        length = struct.unpack(">H", data[2:4])[0]
        off = 4
    while len(data) < off + length:
        data += s.recv(4096)
    text = data[off : off + length].decode(errors="replace")
s.close()
print(code, text)
PY
}

# ---------------------------------------------------------------------------------------------
# Setup: temporary workspace with copies of the fixtures
# ---------------------------------------------------------------------------------------------
port_free || die "127.0.0.1:$WEB_PORT is already in use (set WEB_PORT to another port)"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/latexws-smoke.XXXXXX")"
[ -n "$TMP" ] && [ -d "$TMP" ] || die "could not create a temporary directory"
chmod 755 "$TMP"
WS_DIR="$TMP/workspace"
OUT="$TMP/out"
mkdir -p "$WS_DIR" "$OUT"
BODY="$OUT/body"
HDRS="$OUT/headers"
cp -R "$ROOT/tests/fixtures/projects/thesis" "$WS_DIR/thesis"
cp -R "$ROOT/tests/fixtures/projects/broken" "$WS_DIR/broken"
# The API runs as uid 10001; on Linux the bind-mounted copy must be accessible to it.
chmod -R a+rwX "$WS_DIR"

export WORKSPACE_DIR="$WS_DIR"
export WEB_PORT
export LATEXWS_LOG_LEVEL="${LATEXWS_LOG_LEVEL:-INFO}"

# Leftovers of a previous aborted run with the dedicated name are removed first.
if [ -n "$(project_resources)" ]; then
  log "removing leftovers of a previous $PROJECT run"
  dc down -v --remove-orphans >/dev/null 2>&1 || true
fi

# ---------------------------------------------------------------------------------------------
# 1. Build and start
# ---------------------------------------------------------------------------------------------
log "docker compose -p $PROJECT up -d --build --wait (workspace $WS_DIR, port $WEB_PORT)"
STACK_STARTED=1
t0=$SECONDS
if dc up -d --build --wait --wait-timeout 300 >&2; then
  T_UP=$((SECONDS - t0))
  pass "stack builds and becomes healthy (up -d --build --wait)" "${T_UP}s"
else
  T_UP=$((SECONDS - t0))
  fail "stack builds and becomes healthy (up -d --build --wait)" "failed after ${T_UP}s"
  exit 1
fi

# Only the web proxy is published, and only on loopback.
published=$(dc port web 8080 2>/dev/null || true)
expect_eq "web publishes 8080 on loopback only" "127.0.0.1:$WEB_PORT" "$published"
api_pub=$(dc port api 8000 2>/dev/null || true)
case "$api_pub" in
  '' | *:0) pass "api has no published port" ;;
  *) fail "api has no published port" "api 8000 is published as $api_pub" ;;
esac

# ---------------------------------------------------------------------------------------------
# 2. Proxy: health, SPA, deep links
# ---------------------------------------------------------------------------------------------
for _ in $(seq 1 30); do
  http GET /api/v1/health "${BROWSER[@]}"
  [ "$HTTP_CODE" = 200 ] && break
  sleep 1
done
expect_eq "GET /api/v1/health through the proxy" 200 "$HTTP_CODE"
expect_eq "health reports ready=True" True "$(jget "$BODY" ready)"
http GET /api/v1/health
expect_eq "health without Origin/Sec-Fetch-Site (CLI-like)" 200 "$HTTP_CODE"
http GET /healthz
expect_eq "proxy /healthz" 200 "$HTTP_CODE"

http GET /
INDEX_CODE=$HTTP_CODE
cp "$BODY" "$OUT/index.html"
if [ "$INDEX_CODE" = 200 ] && grep -qi '<div id="root"' "$OUT/index.html" \
  && grep -qi '<script' "$OUT/index.html"; then
  pass "SPA index served at /" "$(hdr content-type)"
else
  fail "SPA index served at /" "status $INDEX_CODE, content-type $(hdr content-type)"
fi
if [ -n "$(hdr content-security-policy)" ] && [ "$(hdr x-content-type-options)" = nosniff ]; then
  pass "SPA responses carry CSP and nosniff"
else
  fail "SPA responses carry CSP and nosniff" "headers missing"
fi
http GET /projects
if [ "$HTTP_CODE" = 200 ] && cmp -s "$BODY" "$OUT/index.html"; then
  pass "deep link /projects returns index.html"
else
  fail "deep link /projects returns index.html" "status $HTTP_CODE"
fi
# The pdf.js worker is a ".mjs" module: a wrong MIME type makes browsers refuse to start it.
main_js=$(grep -oE 'src="/assets/[^"]+\.js"' "$OUT/index.html" | head -1 | sed 's/^src="//; s/"$//' || true)
mjs=""
if [ -n "$main_js" ]; then
  # The worker is referenced from a lazily loaded chunk: scan the entry bundle and the chunks
  # it names (bounded) for the first ".mjs" file name.
  http GET "$main_js"
  chunks="$(grep -oE '[A-Za-z0-9._-]+\.js' "$BODY" | sort -u | head -60 || true)"
  mjs=$(grep -oE '[A-Za-z0-9._-]+\.mjs' "$BODY" | head -1 || true)
  for chunk in $chunks; do
    [ -z "$mjs" ] || break
    http GET "/assets/$chunk"
    [ "$HTTP_CODE" = 200 ] && mjs=$(grep -oE '[A-Za-z0-9._-]+\.mjs' "$BODY" | head -1 || true)
  done
fi
if [ -n "$mjs" ]; then
  http GET "/assets/$mjs"
  case "$(hdr content-type)" in
    *javascript*) pass "module worker $mjs has a JavaScript MIME type" "$(hdr content-type)" ;;
    *) fail "module worker $mjs has a JavaScript MIME type" "status $HTTP_CODE, $(hdr content-type)" ;;
  esac
else
  fail "module worker (.mjs) referenced by the SPA bundle" "none found in $main_js"
fi
http GET /assets/does-not-exist.js
expect_eq "missing asset is a real 404 (no history fallback)" 404 "$HTTP_CODE"

# ---------------------------------------------------------------------------------------------
# 3. Access model (ADR-0006): no login, same-origin guard
# ---------------------------------------------------------------------------------------------
api GET /api/v1/projects
expect_eq "GET /api/v1/projects with app Origin, no login" 200 "$HTTP_CODE"
if [ -z "$(hdr access-control-allow-origin)" ]; then
  pass "no Access-Control-* headers on API responses"
else
  fail "no Access-Control-* headers on API responses" "$(hdr access-control-allow-origin)"
fi
http GET /api/v1/projects -H 'Origin: http://evil.example'
expect_eq "foreign Origin -> 403" 403 "$HTTP_CODE"
http GET /api/v1/projects -H 'Origin: http://127.0.0.1:9'
expect_eq "app host with another port as Origin -> 403" 403 "$HTTP_CODE"
http GET /api/v1/projects -H "Origin: $ORIGIN" -H 'Sec-Fetch-Site: cross-site'
expect_eq "Sec-Fetch-Site: cross-site -> 403" 403 "$HTTP_CODE"
http GET /api/v1/projects -H 'Sec-Fetch-Site: same-site'
expect_eq "Sec-Fetch-Site: same-site -> 403" 403 "$HTTP_CODE"
http POST /api/v1/projects "${BROWSER[@]}" \
  -H 'Content-Type: application/x-www-form-urlencoded' --data 'rootRelativePath=thesis'
expect_eq "form-encoded POST -> 415" 415 "$HTTP_CODE"
http POST /api/v1/projects "${BROWSER[@]}" -H 'Content-Type: text/plain' --data '{}'
expect_eq "text/plain POST -> 415" 415 "$HTTP_CODE"
http GET /api/v1/health -H 'Host: evil.example'
expect_eq "bad Host on /api -> 421 (nginx)" 421 "$HTTP_CODE"
http GET / -H 'Host: evil.example'
expect_eq "bad Host on the SPA -> 421 (nginx)" 421 "$HTTP_CODE"
http GET /api/v1/health -H "Host: 127.0.0.1:$((WEB_PORT + 1))"
expect_eq "right IP, wrong port in Host -> 421" 421 "$HTTP_CODE"
http GET /api/v1/health -H "Host: localhost:$WEB_PORT"
expect_eq "Host localhost:PORT is allowed" 200 "$HTTP_CODE"

# ---------------------------------------------------------------------------------------------
# 4. Register thesis, trust, root file
# ---------------------------------------------------------------------------------------------
api POST /api/v1/projects '{"rootRelativePath":"thesis","displayName":"thesis"}'
expect_eq "register project thesis" 201 "$HTTP_CODE"
THESIS_ID=$(jget "$BODY" id)
if [ -z "$THESIS_ID" ]; then
  fail "thesis project id returned" "empty"
  exit 1
fi
api PUT "/api/v1/projects/$THESIS_ID/trust" '{"trusted":true}'
expect_eq "trust thesis" 200 "$HTTP_CODE"
api PATCH "/api/v1/projects/$THESIS_ID/settings" '{"rootTex":"main.tex"}'
expect_eq "set root file main.tex" 200 "$HTTP_CODE"
expect_eq "root file persisted" main.tex "$(jget "$BODY" settings.rootTex)"

# ---------------------------------------------------------------------------------------------
# 5. WebSocket (events) through the proxy
# ---------------------------------------------------------------------------------------------
WS_PATH="/api/v1/projects/$THESIS_ID/events"
res=$(ws_probe "$WS_PATH" "$ORIGIN" 2>&1 || true)
case "$res" in
  "101 "*subscribed*) pass "WS events with app Origin: 101 + subscribed" "${res#101 }" ;;
  *) fail "WS events with app Origin: 101 + subscribed" "$res" ;;
esac
res=$(ws_probe "$WS_PATH" "http://evil.example" 2>&1 || true)
expect_eq "WS events with foreign Origin refused (403 handshake)" 403 "${res%% *}"
res=$(ws_probe "$WS_PATH" "" 2>&1 || true)
if [ "${res%% *}" = 101 ]; then
  fail "WS events without Origin refused" "$res"
else
  pass "WS events without Origin refused" "${res%% *}"
fi

# ---------------------------------------------------------------------------------------------
# 6. Build thesis -> PDF
# ---------------------------------------------------------------------------------------------
wait_build() { # project build -> final status (or "timeout(<last status>)")
  local deadline=$((SECONDS + BUILD_TIMEOUT)) st
  while :; do
    api GET "/api/v1/projects/$1/builds/$2"
    st=$(jget "$BODY" status)
    case "$st" in
      succeeded | failed | canceled | interrupted)
        echo "$st"
        return
        ;;
    esac
    if [ "$SECONDS" -ge "$deadline" ]; then
      echo "timeout($st)"
      return
    fi
    sleep 1
  done
}

t_build=$SECONDS
api POST "/api/v1/projects/$THESIS_ID/builds" '{}'
expect_eq "start thesis build (202)" 202 "$HTTP_CODE"
BUILD_ID=$(jget "$BODY" id)
status="none"
if [ -n "$BUILD_ID" ]; then
  status=$(wait_build "$THESIS_ID" "$BUILD_ID")
fi
T_BUILD_THESIS=$((SECONDS - t_build))
if [ "$status" = succeeded ]; then
  pass "thesis build succeeded" "${T_BUILD_THESIS}s"
else
  fail "thesis build succeeded" "status $status ($(jget "$BODY" errorCode) $(jget "$BODY" errorMessage))"
fi

api GET "/api/v1/projects/$THESIS_ID/artifacts/latest"
expect_eq "latest artifact available" 200 "$HTTP_CODE"
ARTIFACT_ID=$(jget "$BODY" artifact.id)
ARTIFACT_SHA=$(jget "$BODY" artifact.pdfSha256)
if [ -n "$ARTIFACT_ID" ]; then
  T_FIRST_PDF=$((SECONDS - t_build))
  PDF_URL="$BASE/api/v1/projects/$THESIS_ID/artifacts/$ARTIFACT_ID/pdf"
  PDF="$OUT/thesis.pdf"
  HTTP_CODE=$(curl -sS -o "$PDF" -D "$HDRS" -w '%{http_code}' --max-time 60 "${BROWSER[@]}" \
    "$PDF_URL" 2>/dev/null) || HTTP_CODE=000
  expect_eq "download PDF through the proxy" 200 "$HTTP_CODE"
  magic=$(head -c 5 "$PDF" 2>/dev/null || true)
  size=$(wc -c <"$PDF" | tr -d ' ')
  expect_eq "PDF starts with %PDF-" "%PDF-" "$magic"
  if [ "$size" -gt 10240 ]; then
    pass "PDF larger than 10 KB" "$size bytes"
  else
    fail "PDF larger than 10 KB" "$size bytes"
  fi
  expect_eq "Content-Type application/pdf" application/pdf "$(hdr content-type)"
  actual_sha=$(python3 -I -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$PDF")
  expect_eq "PDF sha256 equals the artifact record" "$ARTIFACT_SHA" "$actual_sha"
  RANGE_FILE="$OUT/range.bin"
  HTTP_CODE=$(curl -sS -o "$RANGE_FILE" -D "$HDRS" -w '%{http_code}' --max-time 60 "${BROWSER[@]}" \
    -H 'Range: bytes=0-99' "$PDF_URL" 2>/dev/null) || HTTP_CODE=000
  expect_eq "Range request -> 206" 206 "$HTTP_CODE"
  expect_eq "Range response has 100 bytes" 100 "$(wc -c <"$RANGE_FILE" | tr -d ' ')"
else
  fail "PDF download" "no artifact id"
fi

# ---------------------------------------------------------------------------------------------
# 7. Build the broken project -> failed with a diagnostic at main.tex
# ---------------------------------------------------------------------------------------------
api POST /api/v1/projects '{"rootRelativePath":"broken","displayName":"broken"}'
expect_eq "register project broken" 201 "$HTTP_CODE"
BROKEN_ID=$(jget "$BODY" id)
if [ -n "$BROKEN_ID" ]; then
  api PUT "/api/v1/projects/$BROKEN_ID/trust" '{"trusted":true}'
  api PATCH "/api/v1/projects/$BROKEN_ID/settings" '{"rootTex":"main.tex"}'
  api POST "/api/v1/projects/$BROKEN_ID/builds" '{}'
  BBUILD_ID=$(jget "$BODY" id)
  bstatus="none"
  if [ -n "$BBUILD_ID" ]; then bstatus=$(wait_build "$BROKEN_ID" "$BBUILD_ID"); fi
  expect_eq "broken build ends failed" failed "$bstatus"
  api GET "/api/v1/projects/$BROKEN_ID/diagnostics?source=build"
  expect_eq "diagnostics endpoint" 200 "$HTTP_CODE"
  found=$(python3 -I -c '
import json, sys
d = json.load(open(sys.argv[1]))
hits = [i for i in d.get("items", []) if i.get("path") == "main.tex" and i.get("severity") == "error"]
print(hits[0]["message"] if hits else "")
' "$BODY" 2>/dev/null || true)
  if [ -n "$found" ]; then
    pass "diagnostic error at main.tex" "$found"
  else
    fail "diagnostic error at main.tex" "none in: $(head -c 300 "$BODY")"
  fi
else
  fail "broken project registered" "no id"
fi

# ---------------------------------------------------------------------------------------------
# 8. Container isolation (docker compose exec)
# ---------------------------------------------------------------------------------------------
py_in() { # service code -> last output line
  { dc exec -T "$1" python -c "$2" 2>&1 || true; } | tr -d '\r' | tail -1
}

expect_eq "worker has no network (connect 1.1.1.1:53 fails)" BLOCKED "$(py_in worker '
import socket
s = socket.socket(); s.settimeout(3)
try:
    s.connect(("1.1.1.1", 53)); print("REACHABLE")
except OSError:
    print("BLOCKED")
')"
expect_eq "worker cannot resolve DNS" BLOCKED "$(py_in worker '
import socket
try:
    socket.getaddrinfo("example.com", 80); print("RESOLVED")
except OSError:
    print("BLOCKED")
')"
expect_eq "worker has no /workspace and no /state" ABSENT "$(py_in worker '
import os
print("PRESENT" if (os.path.exists("/workspace") or os.path.exists("/state")) else "ABSENT")
')"
expect_eq "worker root filesystem is read-only" RO "$(py_in worker '
import errno
try:
    open("/probe", "w"); print("WRITABLE")
except OSError as e:
    print("RO" if e.errno == errno.EROFS else "ERR%s" % e.errno)
')"
expect_eq "worker runs as uid:gid 10001:10001" "10001:10001" "$(py_in worker '
import os
print("%d:%d" % (os.getuid(), os.getgid()))
')"
expect_eq "worker has no Docker socket" ABSENT "$(py_in worker '
import os
print("PRESENT" if any(os.path.exists(p) for p in ("/var/run/docker.sock", "/run/docker.sock")) else "ABSENT")
')"
expect_eq "worker has no capabilities, no-new-privs set" "CapEff=0000000000000000 NoNewPrivs=1" "$(py_in worker '
f = dict(l.split(":\t", 1) for l in open("/proc/self/status").read().splitlines() if ":\t" in l)
print("CapEff=%s NoNewPrivs=%s" % (f["CapEff"].strip(), f["NoNewPrivs"].strip()))
')"
expect_eq "worker cannot write /requests (read-only mount)" DENIED "$(py_in worker '
try:
    open("/requests/probe", "w"); print("WRITABLE")
except OSError:
    print("DENIED")
')"
expect_eq "api root filesystem is read-only" RO "$(py_in api '
import errno
try:
    open("/probe", "w"); print("WRITABLE")
except OSError as e:
    print("RO" if e.errno == errno.EROFS else "ERR%s" % e.errno)
')"
expect_eq "api has no outbound network (internal network)" BLOCKED "$(py_in api '
import socket
s = socket.socket(); s.settimeout(3)
try:
    s.connect(("1.1.1.1", 53)); print("REACHABLE")
except OSError:
    print("BLOCKED")
')"
expect_eq "api has no Docker socket" ABSENT "$(py_in api '
import os
print("PRESENT" if any(os.path.exists(p) for p in ("/var/run/docker.sock", "/run/docker.sock")) else "ABSENT")
')"
expect_eq "api cannot write /results (read-only mount)" DENIED "$(py_in api '
try:
    open("/results/probe", "w"); print("WRITABLE")
except OSError:
    print("DENIED")
')"
expect_eq "api image has no TeX tools (latexmk, pdflatex)" NONE "$(py_in api '
import shutil
found = [t for t in ("latexmk", "pdflatex", "xelatex", "lualatex") if shutil.which(t)]
print(",".join(found) if found else "NONE")
')"
if texlab_out=$(dc exec -T api texlab --version 2>&1); then
  pass "texlab --version works in the api image" "$(printf '%s' "$texlab_out" | tr -d '\r' | head -1)"
else
  fail "texlab --version works in the api image" "$(printf '%s' "$texlab_out" | head -c 200)"
fi

# ---------------------------------------------------------------------------------------------
# 9. Backup and restore (the same `compose run` calls as `latexws instance backup/restore`)
# ---------------------------------------------------------------------------------------------
project_names() { # -> sorted displayName list of $BODY's items, comma separated
  python3 -I -c '
import json, sys
print(",".join(sorted(p["displayName"] for p in json.load(open(sys.argv[1]))["items"])))
' "$BODY" 2>/dev/null || true
}

BK_DIR="$TMP/backup"
mkdir -p "$BK_DIR"
chmod 777 "$BK_DIR" # the API container writes as uid 10001
api GET /api/v1/projects
NAMES_BEFORE=$(project_names)
if dc run --rm --no-deps -T -v "$BK_DIR:/backup" api backup --output /backup/latexws.sqlite >&2 \
  && [ -s "$BK_DIR/latexws.sqlite" ]; then
  pass "online backup while the stack runs" "$(wc -c <"$BK_DIR/latexws.sqlite" | tr -d ' ') bytes"
else
  fail "online backup while the stack runs" "no latexws.sqlite written"
fi

mkdir -p "$WS_DIR/after-backup"
printf '\\documentclass{article}\\begin{document}x\\end{document}\n' >"$WS_DIR/after-backup/main.tex"
chmod -R a+rwX "$WS_DIR/after-backup"
api POST /api/v1/projects '{"rootRelativePath":"after-backup","displayName":"after-backup"}'
expect_eq "register a project after the backup" 201 "$HTTP_CODE"

dc stop web api >&2 2>&1 || true
printf 'not a database' >"$BK_DIR/garbage.sqlite"
if dc run --rm --no-deps -T -v "$BK_DIR:/backup:ro" api restore --input /backup/garbage.sqlite >/dev/null 2>&1; then
  fail "restore rejects a corrupt backup" "exit 0"
else
  pass "restore rejects a corrupt backup"
fi
if dc run --rm --no-deps -T -v "$BK_DIR:/backup:ro" api restore --input /backup/latexws.sqlite >&2; then
  pass "restore the backup with the API stopped"
else
  fail "restore the backup with the API stopped" "non-zero exit"
fi
if dc up -d --wait --wait-timeout 120 >&2; then
  pass "stack healthy again after restore"
else
  fail "stack healthy again after restore"
fi
api GET /api/v1/projects
expect_eq "restored registry equals the backup (later project gone)" "$NAMES_BEFORE" "$(project_names)"
expect_eq "pre-restore copy kept in the state volume" KEPT "$(py_in api '
import glob
print("KEPT" if glob.glob("/state/latexws.sqlite.pre-restore-*") else "MISSING")
')"

# Done: the cleanup trap prints the summary and sets the exit status.
