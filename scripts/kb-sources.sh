#!/usr/bin/env bash
# Shows which state of David's notes the knowledge base (QMD) should be indexing: per collection of
# QMD's index, the checkout's branch and commit, the remote's default branch and its commit,
# uncommitted notes, open pull requests, and the refresh job's last pull. What QMD has indexed is
# QMD's MCP tool `status`; /kb-status puts both side by side.
#
#   scripts/kb-sources.sh           one line per collection, for people
#   scripts/kb-sources.sh --json    the same as JSON (doctor.sh and /kb-status read it)
#
# The collections come from QMD's index file, <config dir>/<index>.yml: the index is QMD_INDEX
# (default granary), the config dir QMD_CONFIG_DIR, else $XDG_CONFIG_HOME/qmd, else ~/.config/qmd,
# as QMD looks them up. Of that file only `collections.<name>.path` is read; no other key is printed.
# No `qmd` command runs: each one that opens the index takes a write lock on it
# (docs/research/qmd-kb.md, Q4).
#
# The refresh job's state comes from QMD_REFRESH_FILE (default
# ~/.local/state/qmd-granary/refresh.json), which the job writes after each run and this script only
# reads. Accepted shapes: an object keyed by collection name, the same under "collections", or a
# list of entries with "name"; each entry with "path", "branch", "commit", "pull" (or "result":
# `pulled`, `up to date`, `skipped: <reason>`, `failed: <reason>`) and "time" (or "at"). The user and
# password part of a URL in a pull result is dropped before it is printed.
#
# It changes nothing in a checkout: no fetch, pull, switch or commit; `git status` runs without
# optional locks, so it does not even refresh the index. The remote is read with
# `git ls-remote --symref origin HEAD` and pull requests with `gh pr list`, each stopped after
# KB_SOURCES_TIMEOUT seconds (default 10). An origin URL is never printed, only owner/repo from it,
# since it can carry a token. Exit code 0 except for a usage error (2): it reports and never fails.
#
# Runs under macOS bash 3.2 and is fine to call from fish.
set -uo pipefail

usage() {
  echo "usage: scripts/kb-sources.sh [--json]" >&2
  exit 2
}

json=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --json)
      json=1
      shift
      ;;
    *) usage ;;
  esac
done

index="${QMD_INDEX:-granary}"
config_dir="${QMD_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/qmd}"
config_dir="${config_dir%/}"
config_file="$config_dir/$index.yml"
refresh_file="${QMD_REFRESH_FILE:-$HOME/.local/state/qmd-granary/refresh.json}"
refresh_job="gui/$(id -u)/io.github.davidkutt.qmd-granary-refresh"
timeout="${KB_SOURCES_TIMEOUT:-10}"
[[ "$timeout" =~ ^[0-9]+$ && "$timeout" -gt 0 ]] || timeout=10

# Read-only git: no index refresh, no prompt, and nothing from the caller's environment that points
# git at another repository.
export GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY

have() { command -v "$1" >/dev/null 2>&1; }

# limited <command...>: runs the command with stdin from /dev/null and stops it after $timeout
# seconds; status 124 when it ran out of time. macOS has no timeout(1).
limited() {
  local ticks=0 pid
  "$@" </dev/null &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [[ "$ticks" -ge $((timeout * 10)) ]]; then
      kill "$pid" 2>/dev/null
      wait "$pid" 2>/dev/null
      return 124
    fi
    sleep 0.1
    ticks=$((ticks + 1))
  done
  wait "$pid"
}

# A folder from QMD's config: ~ and ~/ name the home directory; trailing slashes go.
expand_home() {
  local path="$1"
  case "$path" in
    "~") path="$HOME" ;;
    "~/"*) path="$HOME/${path#\~/}" ;;
  esac
  while [[ "$path" == */ && "$path" != / ]]; do path="${path%/}"; done
  printf '%s' "$path"
}

# json_str VALUE: VALUE as a JSON string; control characters become spaces or are dropped.
json_str() {
  case "$1" in
    *[\"\\]* | *[[:cntrl:]]*)
      printf '"%s"' "$(printf '%s' "$1" | tr '\t\n\r' '   ' | tr -d '\000-\037' | LC_ALL=C sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"
      ;;
    *) printf '"%s"' "$1" ;;
  esac
}
json_or_null() { if [[ -n "$1" ]]; then json_str "$1"; else printf 'null'; fi; }
# json_list ITEM...: a JSON array of strings.
json_list() {
  local first=1 item
  printf '['
  for item in "$@"; do
    [[ "$first" == 1 ]] || printf ','
    first=0
    json_str "$item"
  done
  printf ']'
}

# "a, b, c" for up to five items, then "and N more".
short_list() {
  local count=$# shown="" item i=0
  for item in "$@"; do
    i=$((i + 1))
    [[ "$i" -le 5 ]] || break
    shown="${shown:+$shown, }$item"
  done
  [[ "$count" -gt 5 ]] && shown="$shown and $((count - 5)) more"
  printf '%s' "$shown"
}
plural() { if [[ "$1" -eq 1 ]]; then printf '%s %s' "$1" "$2"; else printf '%s %ss' "$1" "$2"; fi; }

# owner/repo from a GitHub remote URL (host/owner/repo for another host); nothing for anything else.
# The user and password part of an https URL are dropped, never printed.
github_repo() {
  local url="$1" host path
  case "$url" in
    https://* | http://* | ssh://*)
      url="${url#*://}"
      host="${url%%/*}"
      path="${url#*/}"
      host="${host##*@}"
      host="${host%%:*}"
      ;;
    *@*:*)
      url="${url#*@}"
      host="${url%%:*}"
      path="${url#*:}"
      ;;
    *) return 1 ;;
  esac
  path="${path%/}"
  path="${path%.git}"
  [[ -n "$host" && "$path" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || return 1
  if [[ "$host" == github.com ]]; then printf '%s' "$path"; else printf '%s/%s' "$host" "$path"; fi
}

# ------------------------------------------------------------------ the collections from QMD's config

top_problems=()
top_fixes=()
config_state=missing
collections=()
dirs=()

# The collections' names and paths, one "name<TAB>path" line each. A small reader for the block
# style QMD writes (`qmd collection add`), with plain, single- and double-quoted values; it prints
# nothing but `collections.<name>.path`.
read_collections() {
  node -e '
    const lines = require("fs").readFileSync(process.argv[1], "utf8").split(/\r?\n/);
    const scalar = (raw) => {
      const value = raw.trim();
      let match;
      if ((match = /^"((?:[^"\\]|\\.)*)"/.exec(value))) return JSON.parse(`"${match[1]}"`);
      if ((match = /^\x27((?:[^\x27]|\x27\x27)*)\x27/.exec(value))) return match[1].replace(/\x27\x27/g, "\x27");
      return value.replace(/\s+#.*$/, "").trim();
    };
    const found = [];
    let inside = false, childIndent = -1, fieldIndent = -1, current;
    for (const line of lines) {
      if (/^\s*(#.*)?$/.test(line)) continue;
      const indent = line.length - line.trimStart().length;
      const text = line.trim();
      if (indent === 0) {
        inside = /^collections\s*:\s*(#.*)?$/.test(text);
        childIndent = -1;
        current = undefined;
        continue;
      }
      if (!inside) continue;
      if (childIndent < 0) childIndent = indent;
      if (indent === childIndent) {
        const key = /^("(?:[^"\\]|\\.)*"|\x27(?:[^\x27]|\x27\x27)*\x27|[^\s:#][^:]*?)\s*:\s*(#.*)?$/.exec(text);
        current = key ? { name: scalar(key[1]), path: "" } : undefined;
        if (current) found.push(current);
        fieldIndent = -1;
      } else if (current && indent > childIndent) {
        if (fieldIndent < 0) fieldIndent = indent;
        const path = indent === fieldIndent ? /^path\s*:\s*(.*)$/.exec(text) : null;
        if (path) current.path = scalar(path[1]);
      }
    }
    const clean = (value) => String(value).replace(/[\t\r\n]/g, " ");
    for (const { name, path } of found) if (name) console.log(`${clean(name)}\t${clean(path)}`);
  ' "$1"
}

if [[ ! "$index" =~ ^[A-Za-z0-9._-]+$ ]]; then
  top_problems+=("not checked, QMD_INDEX is not a plain index name")
  top_fixes+=("set QMD_INDEX to the name you give qmd --index, or unset it for granary")
elif [[ ! -f "$config_file" ]]; then
  top_problems+=("not checked, there is no $config_file")
  top_fixes+=("set up QMD's index $index (qmd --index $index collection add <folder> --name <name>), or name it in QMD_INDEX and its folder in QMD_CONFIG_DIR")
elif [[ ! -r "$config_file" ]]; then
  config_state=unreadable
  top_problems+=("not checked, $config_file is not readable")
  top_fixes+=("chmod u+r $config_file")
elif ! have node; then
  config_state=found
  top_problems+=("not checked, node is missing to read $config_file")
  top_fixes+=("brew install node")
else
  config_state=found
  if ! listed="$(read_collections "$config_file" 2>/dev/null)"; then
    config_state=unreadable
    top_problems+=("not checked, $config_file could not be read")
    top_fixes+=("qmd --index $index collection list shows whether QMD can read it")
  else
    while IFS=$'\t' read -r name path; do
      [[ -n "$name" ]] || continue
      collections+=("$name")
      if [[ -n "$path" ]]; then dirs+=("$(expand_home "$path")"); else dirs+=(""); fi
    done <<<"$listed"
    if [[ "${#collections[@]}" -eq 0 ]]; then
      top_problems+=("not checked, $config_file lists no collection")
      top_fixes+=("qmd --index $index collection add <folder> --name <name>")
    fi
  fi
fi

# ------------------------------------------------------------------ the refresh job's last run

refresh_state=missing
refresh_lines=""
if [[ -f "$refresh_file" ]]; then
  refresh_state=found
  if [[ ! -r "$refresh_file" ]] || ! have node || ! refresh_lines="$(node -e '
      const data = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      const holder = data && typeof data === "object" && !Array.isArray(data) && "collections" in data ? data.collections : data;
      const entries = Array.isArray(holder)
        ? holder.map((entry) => [entry && entry.name, entry])
        : holder && typeof holder === "object" ? Object.entries(holder) : null;
      if (!entries) throw new Error("no collections");
      const clean = (value) => (value === undefined || value === null ? "" : String(value))
        .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\/@\s]*@/gi, "$1")
        .replace(/[\t\r\n\x1f]/g, " ")
        .slice(0, 200);
      for (const [name, entry] of entries) {
        if (!name || !entry || typeof entry !== "object") continue;
        console.log([name, entry.branch, entry.commit, entry.pull ?? entry.result, entry.time ?? entry.at].map(clean).join("\x1f"));
      }
    ' "$refresh_file" 2>/dev/null)"; then
    refresh_state=unreadable
    refresh_lines=""
    top_problems+=("the refresh job's state $refresh_file could not be read")
    top_fixes+=("check the refresh job: launchctl print $refresh_job")
  fi
fi

# refresh_entry NAME sets r_found, r_branch, r_commit, r_pull and r_time from the refresh job's run.
refresh_entry() {
  local name branch commit pull time
  r_found=0 r_branch="" r_commit="" r_pull="" r_time=""
  # Fields are split on the unit separator: a tab would merge empty fields.
  while IFS=$'\x1f' read -r name branch commit pull time; do
    if [[ -n "$name" && "$name" == "$1" ]]; then
      r_found=1 r_branch="$branch" r_commit="$commit" r_pull="$pull" r_time="$time"
    fi
  done <<<"$refresh_lines"
}

# ------------------------------------------------------------------ one source

# check_source COLLECTION DIR sets the s_* variables below, and the r_* ones of refresh_entry.
check_source() {
  local collection="$1" dir="$2" out line url status number branch title numbers="" note_count pr_count
  s_checked=0 s_branch="" s_commit="" s_head="" s_default="" s_default_from=""
  s_remote_checked=0 s_remote_commit="" s_remote_reason="" s_relation="" s_repo=""
  s_prs_checked=0 s_prs_reason="" s_status=warn
  s_notes=() s_pr_numbers=() s_pr_titles=() s_pr_branches=() s_problems=() s_fixes=()
  refresh_entry "$collection"

  if [[ -z "$dir" ]]; then
    s_problems=("not checked, $config_file names no path for it")
    s_fixes=("qmd --index $index collection show $collection shows what QMD knows about it")
    return
  fi
  if [[ ! -d "$dir" ]]; then
    s_problems=("not checked, the folder does not exist")
    s_fixes=("clone the notes repository there, or correct the collection's path in $config_file")
    return
  fi
  if [[ ! -e "$dir/.git" ]]; then
    s_problems=("not checked, the folder is not a git checkout")
    s_fixes=("make it a clone of the notes repository, or correct the collection's path in $config_file")
    return
  fi
  s_checked=1

  s_branch="$(git -C "$dir" symbolic-ref --short -q HEAD 2>/dev/null)"
  s_head="$(git -C "$dir" rev-parse -q --verify HEAD 2>/dev/null)"
  s_commit="$(git -C "$dir" rev-parse -q --short HEAD 2>/dev/null)"

  # Notes in the working tree but in no commit: QMD indexes them on its next update anyway.
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    line="${line:3}"
    s_notes+=("${line##* -> }")
  done < <(git -C "$dir" -c core.quotePath=false status --porcelain --untracked-files=all -- '*.md' 2>/dev/null)

  url="$(git -C "$dir" config --get remote.origin.url 2>/dev/null)"
  if [[ -z "$url" ]]; then
    s_remote_reason="no origin remote"
  else
    out="$(limited git -C "$dir" ls-remote --symref origin HEAD 2>/dev/null)"
    status=$?
    if [[ "$status" -eq 124 ]]; then
      s_remote_reason="no answer within ${timeout}s"
    elif [[ "$status" -ne 0 ]]; then
      s_remote_reason="unreachable (offline, or no access)"
    else
      while IFS= read -r line; do
        case "$line" in
          "ref: refs/heads/"*) line="${line#ref: refs/heads/}" && s_default="${line%%[[:space:]]*}" ;;
          *[[:space:]]HEAD) s_remote_commit="${line%%[[:space:]]*}" ;;
        esac
      done <<<"$out"
      if [[ -n "$s_remote_commit" ]]; then
        s_remote_checked=1
        [[ -n "$s_default" ]] && s_default_from=remote
      else
        s_remote_reason="the remote has no default branch"
      fi
    fi
  fi
  # Offline, the clone still knows the remote's default branch from when it was cloned.
  if [[ -z "$s_default" ]]; then
    s_default="$(git -C "$dir" symbolic-ref --short -q refs/remotes/origin/HEAD 2>/dev/null)"
    s_default="${s_default#origin/}"
    [[ -n "$s_default" ]] && s_default_from=clone
  fi

  if [[ "$s_remote_checked" == 1 && -n "$s_head" ]]; then
    if [[ "$s_head" == "$s_remote_commit" ]]; then
      s_relation=same
    elif ! git -C "$dir" cat-file -e "$s_remote_commit^{commit}" 2>/dev/null; then
      s_relation=unfetched
    elif git -C "$dir" merge-base --is-ancestor "$s_head" "$s_remote_commit" 2>/dev/null; then
      s_relation=behind
    elif git -C "$dir" merge-base --is-ancestor "$s_remote_commit" "$s_head" 2>/dev/null; then
      s_relation=ahead
    else
      s_relation=diverged
    fi
  fi

  if [[ -n "$url" ]]; then
    s_repo="$(github_repo "$url")"
  fi
  if [[ -z "$url" ]]; then
    s_prs_reason="no origin remote"
  elif [[ -z "$s_repo" ]]; then
    s_prs_reason="origin is not a GitHub repository"
  elif ! have gh; then
    s_prs_reason="gh is not installed"
  elif ! have node; then
    s_prs_reason="node is missing to read gh's answer"
  else
    out="$(limited gh pr list --repo "$s_repo" --state open --json number,title,headRefName 2>/dev/null)"
    status=$?
    if [[ "$status" -eq 124 ]]; then
      s_prs_reason="gh gave no answer within ${timeout}s"
    elif [[ "$status" -ne 0 ]]; then
      s_prs_reason="gh pr list failed (not signed in, offline, or no access)"
    elif out="$(printf '%s' "$out" | node -e '
        let text = "";
        process.stdin.on("data", (chunk) => (text += chunk)).on("end", () => {
          const prs = JSON.parse(text);
          if (!Array.isArray(prs)) throw new Error("not a list");
          const clean = (value) => String(value ?? "").replace(/[\t\n\r]/g, " ");
          for (const pr of prs) console.log([Number(pr.number), clean(pr.headRefName), clean(pr.title)].join("\t"));
        });' 2>/dev/null)"; then
      s_prs_checked=1
      while IFS=$'\t' read -r number branch title; do
        [[ "$number" =~ ^[0-9]+$ ]] || continue
        s_pr_numbers+=("$number")
        s_pr_branches+=("$branch")
        s_pr_titles+=("$title")
      done <<<"$out"
    else
      s_prs_reason="gh gave an answer that is not a list of pull requests"
    fi
  fi

  # Problems and their fixes, in the order to do them; every problem has a fix.
  note_count="${#s_notes[@]}"
  pr_count="${#s_pr_numbers[@]}"
  local tagged=()
  for number in ${s_pr_numbers[@]+"${s_pr_numbers[@]}"}; do tagged+=("#$number"); done
  [[ "$pr_count" -gt 0 ]] && numbers="$(short_list "${tagged[@]}")"
  if [[ "$note_count" -gt 0 ]]; then
    s_problems+=("$(plural "$note_count" "uncommitted note") ($(short_list "${s_notes[@]}")), indexed but in no commit")
    s_fixes+=("commit or remove $(short_list "${s_notes[@]}")")
  fi
  if [[ -z "$s_head" ]]; then
    s_problems+=("no commit yet")
    s_fixes+=("commit the notes and push them")
  fi
  if [[ -n "$s_default" && "$s_branch" != "$s_default" ]]; then
    if [[ -z "$s_branch" ]]; then
      s_problems+=("detached HEAD, not on $s_default")
    else
      s_problems+=("on $s_branch, not on $s_default")
    fi
    s_fixes+=("git -C $dir switch $s_default")
  fi
  if [[ "$pr_count" -gt 0 ]]; then
    s_problems+=("$(plural "$pr_count" "open pull request") ($numbers), not on $s_default yet")
  fi
  case "$s_relation" in
    behind) s_problems+=("behind origin/$s_default") ;;
    unfetched) s_problems+=("origin/$s_default has commits this checkout has not fetched") ;;
    ahead) s_problems+=("ahead of origin/$s_default: local commits not on the remote") ;;
    diverged) s_problems+=("diverged from origin/$s_default") ;;
  esac
  if [[ "$pr_count" -gt 0 ]]; then
    s_fixes+=("merge $numbers, then git -C $dir pull --ff-only")
  elif [[ "$s_relation" == behind || "$s_relation" == unfetched ]]; then
    s_fixes+=("git -C $dir pull --ff-only")
  fi
  case "$s_relation" in
    ahead) s_fixes+=("push the local commits or open a pull request for them") ;;
    diverged) s_fixes+=("bring the local commits and origin/$s_default together by hand") ;;
  esac
  if [[ "$s_remote_checked" != 1 ]]; then
    s_problems+=("remote not checked, $s_remote_reason")
    if [[ "$s_remote_reason" == "no origin remote" ]]; then
      s_fixes+=("git -C $dir remote add origin <url of the notes repository>")
    else
      s_fixes+=("run this again when online")
    fi
  fi
  # The refresh job's last pull: only its failures and skips are problems.
  if [[ "$refresh_state" == found && "$r_found" != 1 ]]; then
    s_problems+=("not in the refresh job's last run")
    s_fixes+=("check the refresh job: launchctl print $refresh_job")
  fi
  local outcome="" reason=""
  case "$r_pull" in
    failed*) outcome="the refresh job's last pull failed" reason="${r_pull#failed}" ;;
    skipped*) outcome="the refresh job skipped the last pull" reason="${r_pull#skipped}" ;;
  esac
  if [[ -n "$outcome" ]]; then
    reason="${reason#:}"
    reason="${reason#"${reason%%[![:space:]]*}"}"
    s_problems+=("$outcome${r_time:+ at $r_time}${reason:+ ($reason)}")
    s_fixes+=("fix the cause, then wait for the refresh job's next run, or git -C $dir pull --ff-only")
  fi
  if [[ "$s_prs_checked" != 1 && "$s_prs_reason" != "no origin remote" ]]; then
    s_problems+=("pull requests not checked, $s_prs_reason")
    case "$s_prs_reason" in
      "gh is not installed") s_fixes+=("brew install gh, then gh auth login") ;;
      gh\ pr\ list\ failed*) s_fixes+=("gh auth status shows why; gh auth login if signed out") ;;
      "origin is not a GitHub repository") s_fixes+=("nothing, if the notes live outside GitHub") ;;
      "node is missing"*) s_fixes+=("brew install node") ;;
      *"no answer"*) s_fixes+=("run this again when online") ;;
      *) s_fixes+=("gh pr list --repo $s_repo shows the answer") ;;
    esac
  fi
  [[ "${#s_problems[@]}" -eq 0 ]] && s_status=ok
}

# ------------------------------------------------------------------ output

# The refresh job's entry of the collection check_source looked at, as JSON (null without one).
refresh_json() {
  if [[ "$r_found" != 1 ]]; then
    printf 'null'
    return
  fi
  printf '{"branch":%s,"commit":%s,"pull":%s,"time":%s}' "$(json_or_null "$r_branch")" "$(json_or_null "$r_commit")" "$(json_or_null "$r_pull")" "$(json_or_null "$r_time")"
}

if [[ "$json" == 1 ]]; then
  printf '{"version":2,"index":%s,"configFile":%s,"config":%s,"refreshFile":%s,"refresh":%s,' \
    "$(json_str "$index")" "$(json_str "$config_file")" "$(json_str "$config_state")" "$(json_str "$refresh_file")" "$(json_str "$refresh_state")"
  printf '"status":%s,"problems":%s,"fixes":%s,"sources":[' "$(json_str "$([[ "${#top_problems[@]}" -eq 0 ]] && echo ok || echo warn)")" \
    "$(json_list ${top_problems[@]+"${top_problems[@]}"})" "$(json_list ${top_fixes[@]+"${top_fixes[@]}"})"
  for i in ${collections[@]+"${!collections[@]}"}; do
    check_source "${collections[$i]}" "${dirs[$i]}"
    [[ "$i" -eq 0 ]] || printf ','
    printf '{"collection":%s,"dir":%s,"checked":%s,' "$(json_str "${collections[$i]}")" "$(json_or_null "${dirs[$i]}")" "$([[ "$s_checked" == 1 ]] && echo true || echo false)"
    printf '"branch":%s,"commit":%s,"head":%s,' "$(json_or_null "$s_branch")" "$(json_or_null "$s_commit")" "$(json_or_null "$s_head")"
    printf '"defaultBranch":%s,"defaultBranchFrom":%s,' "$(json_or_null "$s_default")" "$(json_or_null "$s_default_from")"
    printf '"remote":{"checked":%s,"commit":%s,"reason":%s},' "$([[ "$s_remote_checked" == 1 ]] && echo true || echo false)" "$(json_or_null "$s_remote_commit")" "$(json_or_null "$s_remote_reason")"
    printf '"relation":%s,' "$(json_or_null "$s_relation")"
    printf '"uncommitted":%s,' "$(json_list ${s_notes[@]+"${s_notes[@]}"})"
    printf '"repo":%s,"pullRequests":{"checked":%s,"open":[' "$(json_or_null "$s_repo")" "$([[ "$s_prs_checked" == 1 ]] && echo true || echo false)"
    for j in ${s_pr_numbers[@]+"${!s_pr_numbers[@]}"}; do
      [[ "$j" -eq 0 ]] || printf ','
      printf '{"number":%s,"title":%s,"branch":%s}' "${s_pr_numbers[$j]}" "$(json_str "${s_pr_titles[$j]}")" "$(json_str "${s_pr_branches[$j]}")"
    done
    printf '],"reason":%s},' "$(json_or_null "$s_prs_reason")"
    printf '"refresh":%s,' "$(refresh_json)"
    printf '"status":%s,"problems":%s,"fixes":%s}' "$(json_str "$s_status")" "$(json_list ${s_problems[@]+"${s_problems[@]}"})" "$(json_list ${s_fixes[@]+"${s_fixes[@]}"})"
  done
  printf ']}\n'
  exit 0
fi

for i in ${top_problems[@]+"${!top_problems[@]}"}; do
  echo "warn  sources: ${top_problems[$i]}. Fix: ${top_fixes[$i]}"
done
for i in ${collections[@]+"${!collections[@]}"}; do
  check_source "${collections[$i]}" "${dirs[$i]}"
  collection="${collections[$i]}"
  dir="${dirs[$i]:-(no path)}"
  refreshed=""
  [[ "$r_found" == 1 ]] && refreshed="; refresh job: ${r_pull:-no result}${r_time:+ at $r_time}"
  if [[ "$s_status" == ok ]]; then
    echo "ok    $collection: $dir on ${s_branch:-detached HEAD} at $s_commit, as on the remote; no uncommitted notes, no open pull requests$refreshed"
  else
    problems="$(printf '%s; ' "${s_problems[@]}")"
    line="warn  $collection: $dir"
    [[ "$s_checked" == 1 ]] && line="$line (${s_branch:-detached HEAD} at ${s_commit:-no commit})"
    line="$line: ${problems%; }"
    if [[ "${#s_fixes[@]}" -gt 0 ]]; then
      fixes="$(printf '%s; ' "${s_fixes[@]}")"
      line="$line. Fix: ${fixes%; }"
    fi
    echo "$line"
  fi
done
exit 0
