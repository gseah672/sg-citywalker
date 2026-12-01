# Shared helpers for tools/update_data.sh and tools/start_router.sh (bash 3.2 or later).
# Sourced, not run.

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
ENG="$ROOT/engine"
SRC="$ROOT/tools/data_sources.json"
JAR="$ENG/graphhopper-web-11.1.jar"

say() { printf '\n== %s\n' "$*"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
die() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }

# limit SECONDS COMMAND...: stops COMMAND after SECONDS (macOS has no "timeout").
limit() { local s=$1; shift; perl -e 'alarm shift; exec @ARGV' "$s" "$@"; }

sha256of() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1; else sha256sum "$1" | cut -d' ' -f1; fi
}
md5of() {
  if command -v md5sum >/dev/null 2>&1; then md5sum "$1" | cut -d' ' -f1; else md5 -q "$1"; fi
}

# Finds a JDK 21 or later (java and javac). Sets JAVA and JAVAC.
find_java() {
  local c major home=""
  if [ "$(uname)" = Darwin ] && [ -x /usr/libexec/java_home ]; then home=$(/usr/libexec/java_home -v 21+ 2>/dev/null || true); fi
  for c in "${JAVA_HOME:-/nonexistent}/bin/java" "${home:-/nonexistent}/bin/java" \
           /opt/homebrew/opt/openjdk@21/bin/java /usr/local/opt/openjdk@21/bin/java \
           /opt/homebrew/opt/openjdk/bin/java /usr/local/opt/openjdk/bin/java \
           "$(command -v java 2>/dev/null || echo /nonexistent)"; do
    [ -x "$c" ] || continue
    # On macOS /usr/bin/java is a stub that opens an install dialog when no JDK is set up.
    if [ "$(uname)" = Darwin ] && [ "$c" = /usr/bin/java ] && [ -z "$home" ]; then continue; fi
    major=$("$c" -XshowSettings:properties -version 2>&1 | awk -F'= ' '/java.specification.version/{print $2}')
    major=${major%%.*}
    if [ "${major:-0}" -ge 21 ] 2>/dev/null && [ -x "$(dirname "$c")/javac" ]; then
      JAVA=$c; JAVAC="$(dirname "$c")/javac"; return 0
    fi
  done
  return 1
}

router_running() { curl -s -m 2 http://localhost:8989/health 2>/dev/null | grep -q OK; }
