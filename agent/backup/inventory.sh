#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# What this machine has to back up, as JSON on stdout, for the backup control
# screen's schedule editor and host details:
#
#   databases   every DB_<NAME> / BACKUP_DB_<NAME> the backup may dump, with
#               its engine and what is wrong with it, if anything. Never the
#               URL itself: it holds a password.
#   volumes     every Docker volume, the containers using it, and its size
#   dirs        a shallow folder scan, to suggest paths from
#   repository  where the backups go (without credentials), its size, and the
#               last integrity check
#
# Sizes come from du, which reads every file below a folder: they are
# measured at most every BACKUP_SIZES_HOURS (6) and kept in between.
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

# shellcheck disable=SC1091
[[ -f /run/backup.env ]] && . /run/backup.env
# shellcheck source=../lib/db-url.sh
. /usr/local/lib/db-url.sh

ROOT=/rootfs
SIZES=/run/inventory-sizes.tsv   # path<TAB>bytes, from the last du
METRICS=/metrics/restic.prom

# ── Databases ───────────────────────────────────────────────────────────────
databases() {
  declare -A urls=() vars=()
  while IFS='=' read -r key url; do urls["${key#DB_}"]="$url"; vars["${key#DB_}"]="$key"; done < <(db_vars)
  while IFS='=' read -r -d '' key value; do
    [[ "$key" =~ ^BACKUP_DB_([A-Za-z0-9_]+)$ ]] || continue
    urls["${BASH_REMATCH[1]}"]="$value"; vars["${BASH_REMATCH[1]}"]="$key"
  done < <(env -0)
  [[ "${BACKUP_DATABASES:-true}" == true ]] || { echo '[]'; return; }
  for key in $(printf '%s\n' "${!urls[@]}" | sort); do
    local name engine='' problem
    name="$(db_name "DB_$key")"
    problem="$(db_problem "$name" "${urls[$key]}")"
    if parse_url "${urls[$key]}"; then engine="$(db_engine "$U_SCHEME" 2>/dev/null || true)"; fi
    jq -nc --arg name "$name" --arg engine "$engine" --arg var "${vars[$key]}" --arg problem "$problem" \
      '{name: $name, engine: $engine, var: $var} + (if $problem == "" then {} else {problem: $problem} end)'
  done | jq -sc '.'
}

# ── Sizes, measured now and then ────────────────────────────────────────────
measure_sizes() {
  local tmp="$SIZES.new" top=()
  # Not /var/lib: it holds Docker's image layers, which du would read whole.
  for d in etc home opt root srv var/www var/mail var/vmail var/backups var/log usr/local; do
    [[ -d "$ROOT/$d" ]] && top+=("$ROOT/$d")
  done
  {
    # Folders two levels deep under the usual places; Docker volumes one by one.
    [[ ${#top[@]} -eq 0 ]] || timeout 600 du -k -d 2 "${top[@]}" 2>/dev/null
    for v in "$ROOT"/var/lib/docker/volumes/*/_data; do
      [[ -d "$v" ]] && timeout 300 du -sk "$v" 2>/dev/null
    done
  } | awk -F'\t' -v root="$ROOT" '{ p = substr($2, length(root) + 1); print p "\t" $1 * 1024 }' > "$tmp"
  mv "$tmp" "$SIZES"
}
if [[ ! -s "$SIZES" ]] || [[ -n "$(find "$SIZES" -mmin +$(( ${BACKUP_SIZES_HOURS:-6} * 60 )) 2>/dev/null)" ]]; then
  measure_sizes
fi
sizes_json() { jq -Rn '[inputs | split("\t") | {key: .[0], value: (.[1] | tonumber)}] | from_entries' < "$SIZES" 2>/dev/null || echo '{}'; }

# ── Docker volumes, and which containers use them ───────────────────────────
volumes() {
  local users
  # Read from Docker's own files: this container has no Docker socket.
  users="$(for f in "$ROOT"/var/lib/docker/containers/*/config.v2.json; do
             [[ -f "$f" ]] && jq -c '.Name as $n | [.MountPoints[]? | select(.Type == "volume") | {v: .Name, c: ($n | ltrimstr("/"))}]' "$f" 2>/dev/null
           done | jq -sc 'add // [] | group_by(.v) | map({key: .[0].v, value: map(.c) | unique}) | from_entries')"
  [[ -n "$users" ]] || users='{}'
  for d in "$ROOT"/var/lib/docker/volumes/*/; do
    [[ -d "$d/_data" ]] || continue
    basename "$d"
  done | jq -Rn --argjson users "$users" --argjson sizes "$(sizes_json)" \
    '[inputs | select(length > 0) | {name: ., containers: ($users[.] // []),
      size_bytes: ($sizes["/var/lib/docker/volumes/\(.)/_data"] // null)}]'
}

# ── A shallow folder scan ───────────────────────────────────────────────────
dirs() {
  # Three levels deep, without what the kernel makes up, Docker's internals,
  # and the operating system's own files.
  find "$ROOT" -mindepth 1 -maxdepth 3 \
    \( -path "$ROOT/proc" -o -path "$ROOT/sys" -o -path "$ROOT/dev" -o -path "$ROOT/run" \
       -o -path "$ROOT/tmp" -o -path "$ROOT/var/lib/docker" -o -path "$ROOT/var/lib/containerd" \
       -o -path "$ROOT/snap" -o -path "$ROOT/boot" -o -path "$ROOT/lost+found" \
       -o -path "$ROOT/usr" -o -path "$ROOT/lib*" -o -path "$ROOT/bin" -o -path "$ROOT/sbin" \
       -o -path "$ROOT/var/cache" -o -path "$ROOT/var/tmp" -o -path "$ROOT/var/lib/apt" -o -path "$ROOT/var/lib/dpkg" \) -prune \
    -o -type d -print 2>/dev/null \
    | head -n 5000 | sed "s#^$ROOT##" \
    | { cat; [[ -d "$ROOT/usr/local" ]] && echo /usr/local; } \
    | jq -Rn --argjson sizes "$(sizes_json)" '[inputs | select(length > 0) | {path: ., size_bytes: ($sizes[.] // null)}]'
}

# ── The repository ──────────────────────────────────────────────────────────
metric() { awk -v k="$1" '$1 == k { print $2 }' "$METRICS" 2>/dev/null; }
check_json() {
  local ok at
  ok="$(metric restic_check_success)"; at="$(metric restic_check_last_timestamp_seconds)"
  [[ -n "$ok" && -n "$at" ]] || { echo null; return; }
  jq -nc --argjson ok "$([[ "$ok" == 1 ]] && echo true || echo false)" \
    --arg at "$(date -u -d "@${at%.*}" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null)" \
    --arg message "$(head -c 2000 /metrics/check.log 2>/dev/null)" \
    '{ok: $ok, at: $at} + (if $message == "" then {} else {message: $message} end)'
}

jq -nc \
  --argjson databases "$(databases)" \
  --argjson volumes "$(volumes)" \
  --argjson dirs "$(dirs)" \
  --arg repository "$(sed -E 's#//[^@/]*@#//#' <<<"${RESTIC_REPOSITORY:-}")" \
  --arg size "$(metric restic_repository_size_bytes)" \
  --argjson check "$(check_json)" \
  --argjson max_age "${BACKUP_MAX_AGE_HOURS:-26}" \
  --argjson poll "${BACKUP_POLL_SECONDS:-30}" \
  '{databases: $databases, volumes: $volumes, dirs: $dirs, repository: $repository,
    repository_size_bytes: (if $size == "" then null else ($size | tonumber) end),
    check: $check, max_age_hours: $max_age, poll_seconds: $poll}'
