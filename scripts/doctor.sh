#!/usr/bin/env bash
# Tells you whether this machine is ready for weaver: tools, links, credentials, models.
#
#   scripts/doctor.sh                 check the machine for interactive sessions
#   scripts/doctor.sh --docker        also check what headless runs need (docker/pi-run.sh): the
#                                     Docker daemon, the image, and the container key as a must
#   scripts/doctor.sh --repo <path>   also check a repository weaver is about to work in
#   scripts/doctor.sh --cursor        also check the Cursor adapter: its links, the Node its hooks
#                                     start (a broken one blocks every command in Cursor), the
#                                     trust list, and what else Cursor loads from ~/.claude
#
# Every check prints one line that starts with PASS, WARN or FAIL; a WARN or FAIL line ends with
# the fix. A SKIP line names checks that were left out and how to include them; it counts as
# neither. Exit code 1 when any check failed, else 0. The script only reads: it changes nothing,
# prints no secret and makes no request that costs tokens. One exception to "changes nothing": the
# knowledge-base check connects through Pi, and Pi may refresh its own token for it. The knowledge
# base's sources (scripts/kb-sources.sh) are read with git ls-remote and gh, never fetched.
#
# Runs under macOS bash 3.2 and is fine to call from fish.
set -uo pipefail

usage() {
  echo "usage: scripts/doctor.sh [--docker] [--repo <path>] [--cursor]" >&2
  exit 2
}

target_repo=""
check_docker=0
check_cursor=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --docker)
      check_docker=1
      shift
      ;;
    --cursor)
      check_cursor=1
      shift
      ;;
    --repo)
      [[ $# -ge 2 ]] || usage
      target_repo="$2"
      shift 2
      ;;
    -h | --help) usage ;;
    *) usage ;;
  esac
done

weaver_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
expected_dir="$HOME/dev/weaver"
image="${PI_IMAGE:-weaver-pi}"
keychain_service="${PI_RUN_KEYCHAIN_SERVICE:-weaver-container-key}"
keychain_user="${USER:-$(id -un)}"

fails=0
warns=0
pass() { echo "PASS  $1"; }
warn() {
  echo "WARN  $1"
  warns=$((warns + 1))
}
fail() {
  echo "FAIL  $1"
  fails=$((fails + 1))
}
skip() { echo "SKIP  $1"; }
have() { command -v "$1" >/dev/null 2>&1; }

# version_cmp A B prints -1, 0 or 1. Compares major.minor.patch; a leading "v" and suffixes such
# as "-beta.1" are ignored.
version_cmp() {
  local a="${1#v}" b="${2#v}" old_ifs="$IFS" i x y
  IFS=.
  # shellcheck disable=SC2206 # split on dots on purpose
  local left=($a) right=($b)
  IFS="$old_ifs"
  for i in 0 1 2; do
    x="${left[$i]:-0}"
    y="${right[$i]:-0}"
    x="${x%%[!0-9]*}"
    y="${y%%[!0-9]*}"
    x="${x:-0}"
    y="${y:-0}"
    if ((10#$x < 10#$y)); then
      echo -1
      return
    fi
    if ((10#$x > 10#$y)); then
      echo 1
      return
    fi
  done
  echo 0
}

# ------------------------------------------------------------------ repository

if [[ "$(cd "$expected_dir" 2>/dev/null && pwd -P)" == "$weaver_dir" ]]; then
  pass "repo: weaver is at $expected_dir"
else
  fail "repo: weaver is at $weaver_dir, but agent/settings.json loads it from $expected_dir. Fix: move it there, or ln -s \"$weaver_dir\" \"$expected_dir\""
fi

agent_changes="$(git -C "$weaver_dir" status --short agent/ 2>/dev/null)"
if [[ -z "$agent_changes" ]]; then
  pass "repo: agent/ has no uncommitted changes"
else
  changed="$(echo "$agent_changes" | awk '{ print $NF }' | tr '\n' ' ')"
  warn "repo: uncommitted changes in ${changed% } (Pi writes model switches into the linked settings.json). Fix: git -C $weaver_dir checkout agent/settings.json, or commit them if they are the new default"
fi

# ------------------------------------------------------------------ tools

wanted_pi="$(sed -n 's/.*"@earendil-works\/pi-coding-agent": *"\([0-9][^"]*\)".*/\1/p' "$weaver_dir/package.json" | tail -1)"
if ! have pi; then
  fail "pi: not found on PATH. Fix: install Pi ${wanted_pi:-} (npm install -g @earendil-works/pi-coding-agent@${wanted_pi:-latest})"
else
  pi_version="$(pi --version 2>/dev/null | tail -1)"
  if [[ -z "$wanted_pi" ]]; then
    warn "pi: version $pi_version, but package.json names no @earendil-works/pi-coding-agent version to compare with. Fix: check devDependencies in $weaver_dir/package.json"
  else
    case "$(version_cmp "$pi_version" "$wanted_pi")" in
      0) pass "pi: version $pi_version, as in package.json" ;;
      -1) fail "pi: version $pi_version is older than $wanted_pi in package.json. Fix: pi update" ;;
      *) warn "pi: version $pi_version is newer than $wanted_pi, which the tests ran against. Fix: cd $weaver_dir && npm ci && npm run e2e, then raise the version in package.json" ;;
    esac
  fi
fi

if ! have node; then
  fail "node: not found on PATH. Fix: brew install node (22.18 or newer)"
else
  node_version="$(node --version 2>/dev/null)"
  if [[ "$(version_cmp "$node_version" 22.18.0)" == -1 ]]; then
    fail "node: version ${node_version#v} is older than 22.18. Fix: brew upgrade node"
  else
    pass "node: version ${node_version#v} (22.18 or newer)"
  fi
fi

if ! have pnpm; then
  fail "pnpm: not found on PATH. Fix: npm install -g pnpm@10"
else
  pnpm_version="$(pnpm --version 2>/dev/null)"
  case "$pnpm_version" in
    10.*) pass "pnpm: version $pnpm_version (10.x)" ;;
    *) fail "pnpm: version ${pnpm_version:-unknown} is not 10.x. Fix: npm install -g pnpm@10" ;;
  esac
fi

if have uv; then
  pass "uv: $(uv --version 2>/dev/null | head -1)"
else
  fail "uv: not found on PATH. Fix: brew install uv"
fi

# Headless runs in Docker are deferred, so the daemon and the image are checked only on request.
docker_ok=0
if [[ "$check_docker" != 1 ]]; then
  skip "docker: daemon and image not checked; only headless runs (docker/pi-run.sh) need them. Include them: $weaver_dir/scripts/doctor.sh --docker"
elif ! have docker; then
  fail "docker: not found on PATH. Fix: install Docker Desktop and start it"
elif docker info >/dev/null 2>&1; then
  docker_ok=1
  pass "docker: the daemon is reachable"
else
  fail "docker: the daemon is not reachable. Fix: start Docker Desktop"
fi

# ------------------------------------------------------------------ links

if link_report="$("$weaver_dir/scripts/link.sh" --check --claude 2>&1)"; then
  pass "links: agent files and Claude Code skills are linked (scripts/link.sh --check --claude)"
else
  missing="$(echo "$link_report" | grep -c '^missing')"
  foreign="$(echo "$link_report" | grep -m 1 '^foreign' || true)"
  if [[ -n "$foreign" ]]; then
    fail "links: ${foreign#foreign }. Fix: move it away, then $weaver_dir/scripts/link.sh --claude"
  elif [[ "$missing" -gt 0 ]]; then
    fail "links: $missing link(s) missing or pointing elsewhere. Fix: $weaver_dir/scripts/link.sh --claude"
  else
    fail "links: scripts/link.sh --check --claude failed ($(echo "$link_report" | head -1)). Fix: $weaver_dir/scripts/link.sh --claude"
  fi
fi

# ------------------------------------------------------------------ credentials

if have pi; then
  # Without the variable, so that an exported key does not hide a missing login.
  if env -u OPENROUTER_API_KEY pi auth check --provider openrouter >/dev/null 2>&1; then
    pass "credential: Pi is logged in to OpenRouter (pi auth check --provider openrouter)"
  elif [[ -n "${OPENROUTER_API_KEY:-}" ]] && pi auth check --provider openrouter >/dev/null 2>&1; then
    warn "credential: Pi reaches OpenRouter only through the exported OPENROUTER_API_KEY. Fix: start pi, run /login openrouter, then remove the export"
  else
    fail "credential: Pi has no OpenRouter credential. Fix: start pi and run /login openrouter"
  fi
else
  fail "credential: not checked, pi is missing. Fix: install Pi, then start pi and run /login openrouter"
fi

if [[ -z "${OPENROUTER_API_KEY:-}" ]]; then
  pass "credential: OPENROUTER_API_KEY is not exported"
else
  warn "credential: OPENROUTER_API_KEY is exported; Pi uses the login and pi-run.sh ignores the variable, so it only risks spending the key without a limit elsewhere. Fix: remove the export from your shell config (bash/zsh: unset OPENROUTER_API_KEY; fish: set -e OPENROUTER_API_KEY)"
fi

# The same item serves docker/pi-run.sh and the live probe (scripts/probe-openrouter.ts). Without
# --docker only the probe needs it, and the probe also takes PROBE_OPENROUTER_API_KEY: a warning.
if have security; then
  # Existence only: without -w the password is neither read nor printed.
  if security find-generic-password -a "$keychain_user" -s "$keychain_service" >/dev/null 2>&1; then
    pass "credential: Keychain item $keychain_service exists (the key for the live probe and for docker/pi-run.sh)"
  elif [[ "$check_docker" == 1 ]]; then
    fail "credential: Keychain item $keychain_service is missing, so docker/pi-run.sh has no container key. Fix: security add-generic-password -U -a \"$keychain_user\" -s $keychain_service -w"
  else
    warn "credential: Keychain item $keychain_service is missing; the live probe (scripts/probe-openrouter.ts) reads it, and so will docker/pi-run.sh. Fix: security add-generic-password -U -a \"$keychain_user\" -s $keychain_service -w"
  fi
elif [[ "$check_docker" == 1 ]]; then
  warn "credential: no Keychain on this system (no security tool), so the container key is not stored. Fix: set PI_RUN_OPENROUTER_API_KEY for each docker/pi-run.sh call"
else
  warn "credential: no Keychain on this system (no security tool), so the key for the live probe is not stored. Fix: set PROBE_OPENROUTER_API_KEY for each scripts/probe-openrouter.ts call"
fi

# ------------------------------------------------------------------ knowledge base

# Never a FAIL: the knowledge base (granary) runs only while David has started it, and sessions work
# without it. `pi mcp list` connects with Pi's stored sign-in, so the answer is the one a session gets.
granary_dir="${GRANARY_DIR:-$HOME/dev/granary}"
if ! have pi || ! have node; then
  warn "knowledge base: not checked, pi or node is missing. Fix: install them, then run this again"
else
  kb="$(pi mcp list --json 2>/dev/null | node -e '
    let text = "";
    process.stdin.on("data", (chunk) => (text += chunk)).on("end", () => {
      try {
        const kb = JSON.parse(text).servers.find((server) => server.name === "kb");
        console.log(kb ? [kb.enabled === false ? "disabled" : kb.state, (kb.tools || []).length, kb.transport].join("|") : "missing");
      } catch {
        console.log("unreadable");
      }
    });' 2>/dev/null)"
  kb_state="${kb%%|*}"
  kb_rest="${kb#*|}"
  kb_tools="${kb_rest%%|*}"
  kb_url="${kb_rest#*|}"
  case "$kb_state" in
    connected) pass "knowledge base: kb answers at $kb_url and Pi is signed in ($kb_tools tools)" ;;
    needs-auth) warn "knowledge base: kb answers at $kb_url, but Pi is not signed in; sessions work without it. Fix: pi mcp login kb" ;;
    disabled) warn "knowledge base: kb is switched off in Pi's mcp.json; sessions work without it. Fix: in pi, /mcp, select kb, Enable" ;;
    missing) warn "knowledge base: Pi's mcp.json has no kb server; sessions work without it. Fix: $weaver_dir/scripts/link.sh" ;;
    failed | connecting | disconnected | closed) warn "knowledge base: kb does not answer at $kb_url (granary is not running); sessions work without it. Fix: cd $granary_dir && pnpm stack:up && pnpm dev, then /mcp reconnect kb in a Pi session that is already open" ;;
    *) warn "knowledge base: pi mcp list --json gave no readable answer. Fix: run pi mcp list and read its error" ;;
  esac
fi

# What granary should be indexing: one line per notes folder from granary's .env (scripts/kb-sources.sh,
# which reads only NOTES_DIR and NOTES_SOURCES there). Never a FAIL either, and it works while granary
# is down: git, gh and the network on this machine, nothing from granary.
if ! have node; then
  warn "kb sources: not checked, node is missing. Fix: brew install node"
else
  kb_sources="$("$weaver_dir/scripts/kb-sources.sh" --json 2>/dev/null | node -e '
    let text = "";
    process.stdin.on("data", (chunk) => (text += chunk)).on("end", () => {
      const fix = (fixes) => (fixes.length ? `. Fix: ${fixes.join("; ")}` : "");
      let report;
      try {
        report = JSON.parse(text);
      } catch {
        console.log("WARN|kb sources: scripts/kb-sources.sh --json gave no readable answer. Fix: run scripts/kb-sources.sh and read its output");
        return;
      }
      if (report.status !== "ok") console.log(`WARN|kb sources: ${report.problems.join("; ")}${fix(report.fixes)}`);
      for (const source of report.sources) {
        const where = source.checked ? `${source.dir} (${source.branch ?? "detached HEAD"} at ${source.commit ?? "no commit"})` : source.dir;
        if (source.status === "ok") console.log(`PASS|kb sources: ${source.label}: ${where}, as on origin/${source.defaultBranch}; no uncommitted notes, no open pull requests`);
        else console.log(`WARN|kb sources: ${source.label}: ${where}: ${source.problems.join("; ")}${fix(source.fixes)}`);
      }
    });' 2>/dev/null)"
  if [[ -z "$kb_sources" ]]; then
    warn "kb sources: scripts/kb-sources.sh --json gave no answer. Fix: run $weaver_dir/scripts/kb-sources.sh and read its output"
  fi
  while IFS= read -r line; do
    case "$line" in
      PASS\|*) pass "${line#PASS|}" ;;
      WARN\|*) warn "${line#WARN|}" ;;
    esac
  done <<<"$kb_sources"
fi

# ------------------------------------------------------------------ models

logic="$weaver_dir/extensions/lib/router-logic.ts"
model_id() { sed -n "s/^export const $1 = \"\\([^\"]*\\)\";.*/\\1/p" "$logic" | head -1; }
if have pi; then
  model_list="$(pi --list-models 2>/dev/null)"
  for name in FLASH GLM KIMI; do
    id="$(model_id "$name")"
    if [[ -z "$id" ]]; then
      fail "model: no $name model ID found in extensions/lib/router-logic.ts. Fix: check the constants at the top of $logic"
    elif echo "$model_list" | awk -v id="$id" '$1 == "openrouter" && $2 == id { found = 1 } END { exit found ? 0 : 1 }'; then
      pass "model: openrouter/$id is in pi --list-models"
    elif [[ "$name" == KIMI ]]; then
      warn "model: openrouter/$id is not in pi --list-models; /strong kimi falls back to GLM 5.3. Fix: pi update --models; if it stays missing, your OpenRouter privacy settings leave it no provider (node scripts/probe-openrouter.ts shows which)"
    else
      fail "model: openrouter/$id is not in pi --list-models. Fix: pi update --models; if it stays missing, your OpenRouter privacy settings leave it no provider (node scripts/probe-openrouter.ts shows which)"
    fi
  done
else
  fail "model: not checked, pi is missing. Fix: install Pi, then run this again"
fi

# ------------------------------------------------------------------ image

head_commit="$(git -C "$weaver_dir" rev-parse HEAD 2>/dev/null)"
if [[ "$check_docker" != 1 ]]; then
  : # Left out together with the daemon check above; the SKIP line there covers both.
elif [[ "$docker_ok" != 1 ]]; then
  fail "image: not checked, Docker is not reachable. Fix: start Docker Desktop, then $weaver_dir/scripts/build-image.sh"
elif ! labels="$(docker image inspect --format '{{ index .Config.Labels "weaver.commit" }}|{{ index .Config.Labels "weaver.dirty" }}' "$image" 2>/dev/null)"; then
  fail "image: $image does not exist. Fix: $weaver_dir/scripts/build-image.sh"
else
  image_commit="${labels%%|*}"
  image_dirty="${labels#*|}"
  if [[ -z "$image_commit" || "$image_commit" == "<no value>" ]]; then
    fail "image: $image has no weaver.commit label, so its age is unknown. Fix: $weaver_dir/scripts/build-image.sh"
  elif [[ "$image_commit" != "$head_commit" ]]; then
    fail "image: $image was built from ${image_commit:0:7}, the repo is at ${head_commit:0:7}. Fix: $weaver_dir/scripts/build-image.sh"
  elif [[ "$image_dirty" != 0 ]]; then
    fail "image: $image was built with uncommitted changes in the repo (weaver.dirty=$image_dirty). Fix: commit or undo them, then $weaver_dir/scripts/build-image.sh"
  else
    pass "image: $image was built from HEAD (${head_commit:0:7})"
  fi
fi

# ------------------------------------------------------------------ target repository

json_ok() {
  node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$1" >/dev/null 2>&1
}
check_json() {
  local label="$1" file="$2" fix="$3"
  if [[ ! -f "$file" ]]; then
    fail "target: $label is missing. Fix: $fix"
  elif ! have node; then
    fail "target: $label exists, but node is missing to check that it is valid JSON. Fix: install node, then run this again"
  elif json_ok "$file"; then
    pass "target: $label exists and is valid JSON"
  else
    fail "target: $label is not valid JSON. Fix: correct $file (the safety gate blocks every write and command while it is broken)"
  fi
}

if [[ -n "$target_repo" ]]; then
  if [[ ! -d "$target_repo" ]]; then
    fail "target: $target_repo is not a directory. Fix: pass the repository weaver will work in to --repo"
  else
    target="$(cd "$target_repo" && pwd -P)"
    check_json ".pi/protect.json" "$target/.pi/protect.json" "create $target/.pi/protect.json (example: $weaver_dir/templates/undertext/protect.json)"
    check_json ".pi/gate.json" "$target/.pi/gate.json" "cp $weaver_dir/templates/gate.ts.json $target/.pi/gate.json (or gate.py.json) and set its command"
    if [[ ! -f "$target/AGENTS.md" ]]; then
      fail "target: AGENTS.md is missing. Fix: cp $weaver_dir/templates/AGENTS.ts.md $target/AGENTS.md (or AGENTS.py.md) and fill it in"
    else
      todos="$(grep -c 'TODO' "$target/AGENTS.md")"
      if [[ "$todos" -gt 0 ]]; then
        fail "target: AGENTS.md still has $todos line(s) with TODO. Fix: fill in the open sections of $target/AGENTS.md"
      else
        pass "target: AGENTS.md exists and has no TODO left"
      fi
    fi
  fi
fi

# ------------------------------------------------------------------ Cursor adapter

claude_dir="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
if [[ "$check_cursor" == 1 ]]; then
  cursor_report="$("$weaver_dir/scripts/link.sh" --check --cursor 2>&1)"
  cursor_lines="$(echo "$cursor_report" | grep -E '(/\.cursor/|/\.agents/|^(ok|missing) +node )' || true)"
  cursor_missing="$(echo "$cursor_lines" | grep -c '^missing' || true)"
  cursor_foreign="$(echo "$cursor_lines" | grep -m 1 '^foreign' || true)"
  if [[ -n "$cursor_foreign" ]]; then
    fail "cursor: ${cursor_foreign#foreign }. Fix: move it away, then $weaver_dir/scripts/link.sh --cursor"
  elif [[ -z "$cursor_lines" ]]; then
    fail "cursor: scripts/link.sh --check --cursor gave no answer ($(echo "$cursor_report" | head -1)). Fix: $weaver_dir/scripts/link.sh --cursor"
  elif [[ "$cursor_missing" -gt 0 ]]; then
    fail "cursor: $cursor_missing of the adapter's links missing or out of date (hooks, reviewer subagent, skills, Node). Fix: $weaver_dir/scripts/link.sh --cursor"
  else
    pass "cursor: hooks, reviewer subagent and skills are installed (scripts/link.sh --check --cursor)"
  fi

  # With failClosed, a hook that cannot start Node blocks every command, write and read in Cursor.
  node_file="$HOME/.config/weaver/cursor-node"
  cursor_node="$(sed -n '1p' "$node_file" 2>/dev/null)"
  if [[ -z "$cursor_node" ]]; then
    fail "cursor: no Node recorded in $node_file, so Cursor blocks every command and file access. Fix: $weaver_dir/scripts/link.sh --cursor"
  elif [[ "$cursor_node" == *fnm_multishells* ]]; then
    fail "cursor: the recorded Node $cursor_node lies in a per-shell directory of fnm that disappears with the shell. Fix: $weaver_dir/scripts/link.sh --cursor (it records the resolved path)"
  elif [[ ! -x "$cursor_node" ]]; then
    fail "cursor: the recorded Node $cursor_node is gone (a Node update or uninstall?), so Cursor blocks every command and file access. Fix: $weaver_dir/scripts/link.sh --cursor"
  else
    cursor_node_version="$("$cursor_node" --version 2>/dev/null)"
    if [[ -z "$cursor_node_version" ]]; then
      fail "cursor: the recorded Node $cursor_node does not start. Fix: $weaver_dir/scripts/link.sh --cursor"
    elif [[ "$(version_cmp "$cursor_node_version" 22.18.0)" == -1 ]]; then
      fail "cursor: the recorded Node $cursor_node is ${cursor_node_version#v}, older than 22.18. Fix: install a newer Node, then $weaver_dir/scripts/link.sh --cursor"
    else
      pass "cursor: the hooks start Node ${cursor_node_version#v} at $cursor_node"
    fi
  fi

  trust_file="$HOME/.config/weaver/cursor-trusted"
  if [[ ! -e "$trust_file" ]]; then
    warn "cursor: no repository is trusted ($trust_file is missing), so the quality gate runs nowhere; the safety hooks apply anyway. Fix: $weaver_dir/scripts/cursor-trust.sh add <repo>"
  elif [[ ! -r "$trust_file" ]]; then
    fail "cursor: $trust_file is not readable, so the quality gate runs nowhere. Fix: chmod 644 $trust_file"
  else
    trusted_count=0
    gone=""
    while IFS= read -r entry; do
      case "$entry" in "" | \#*) continue ;; esac
      trusted_count=$((trusted_count + 1))
      [[ -d "$entry" ]] || gone="${gone:+$gone, }$entry"
    done <"$trust_file"
    if [[ -n "$gone" ]]; then
      warn "cursor: the trust list names repositories that do not exist: $gone. Fix: $weaver_dir/scripts/cursor-trust.sh remove <path>"
    elif [[ "$trusted_count" -eq 0 ]]; then
      warn "cursor: the trust list is empty, so the quality gate runs nowhere; the safety hooks apply anyway. Fix: $weaver_dir/scripts/cursor-trust.sh add <repo>"
    else
      pass "cursor: $trusted_count repositor$([[ "$trusted_count" -eq 1 ]] && echo y || echo ies) trusted for the quality gate (scripts/cursor-trust.sh list)"
    fi
  fi

  # Cursor also loads skills and hooks from Claude Code's directory (Third-Party Imports, on by default).
  visible=""
  for name in weaver-supervise weaver-handoff weaver-review; do
    [[ -e "$claude_dir/skills/$name" ]] && visible="${visible:+$visible, }$name"
  done
  # "a, b, c" reads "a, b and c"
  [[ "$visible" == *", "* ]] && visible="${visible%, *} and ${visible##*, }"
  if [[ -n "$visible" ]]; then
    warn "cursor: $visible are visible to Cursor through $claude_dir/skills/ as well as ~/.cursor/skills/, which is why they show up twice. Fix: nothing needed; after the Claude Code exit remove the links in $claude_dir/skills/"
  fi
  if [[ -r "$claude_dir/settings.json" ]] && have node; then
    claude_hooks="$(node -e 'try { const hooks = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).hooks; console.log(Object.keys(hooks && typeof hooks === "object" ? hooks : {}).join(", ")) } catch { console.log("") }' "$claude_dir/settings.json" 2>/dev/null)"
    if [[ -n "$claude_hooks" ]]; then
      warn "cursor: $claude_dir/settings.json has hooks ($claude_hooks); Cursor runs them as well, with Cursor's payload (tool Shell, not Bash). Fix: remove them, or turn off Settings → Agents → Third-Party Imports in Cursor"
    fi
  fi
fi

echo "doctor: $fails failed, $warns warning(s)"
[[ "$fails" -eq 0 ]]
