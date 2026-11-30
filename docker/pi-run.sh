#!/usr/bin/env bash
# Runs one headless Pi task in the weaver container against a repository.
#
#   docker/pi-run.sh [-C <repo>] [--role <role>] [--model <provider/id>] [--thinking <level>] [--base <ref>] "<task>"
#
# Only the repository (default: the current directory) is mounted, at /workspace. Inside one
# container, docker/task.sh installs dependencies (pnpm-lock.yaml → pnpm install, uv.lock →
# uv sync, or PI_RUN_SETUP), refreshes the OpenRouter model list for the key, runs Pi with
# --mode json --approve, and then runs the gate command from .pi/gate.json once more as an
# independent check.
#
# Without --role, Pi starts on the router (router/escalate). A role run starts one role on the
# model and thinking level the caller picks (rules: extensions/lib/role-run.ts):
#   --role      scout, planner, worker (agent/agents/<role>.md: body as system prompt, its tools
#               and defaults, plus the knowledge base) or reviewer (prompts/review.md, then the
#               task; no MCP server)
#   --model     a provider/id from enabledModels in agent/settings.json, not the router; default:
#               the role file's model, Kimi K3.1 Pro for reviewer
#   --thinking  off, minimal, low, medium, high, xhigh or max; default: the role file's, max for
#               reviewer
#   --base      reviewer only: the ref the review compares against (default main)
# They reach the container as PI_RUN_ROLE, PI_RUN_MODEL, PI_RUN_THINKING and PI_RUN_BASE. scout,
# planner and reviewer are read-only: if they move HEAD or change a tracked file, the run exits 4;
# the gate runs only after worker and plain runs. Role runs never commit or push.
#
# The knowledge base: the image points kb at http://host.docker.internal:8181/mcp, QMD on the host
# (scripts/container-config.ts); --add-host below maps that name to the host. QMD has to accept the
# name (QMD_ALLOWED_HOSTS=host.docker.internal). While it does not answer, runs go on without it.
#
# Environment:
# The container runs Pi with --approve, so it only gets the container's own OpenRouter key (the
# one with a credit limit). The key is looked up in this order and reaches the container as
# OPENROUTER_API_KEY, through the environment only:
#   1. PI_RUN_OPENROUTER_API_KEY
#   2. the macOS Keychain item (wherever the `security` tool exists):
#        security find-generic-password -a "$USER" -s weaver-container-key -w
#      Store it once with (asks for the key, so it stays out of the shell history):
#        security add-generic-password -U -a "$USER" -s weaver-container-key -w
#   3. OPENROUTER_API_KEY, only with PI_RUN_ALLOW_INTERACTIVE_KEY=1
# Without a key the script exits 64. It never uses the interactive key on its own.
#
# Environment:
#   PI_RUN_OPENROUTER_API_KEY     the container key, see above
#   PI_RUN_KEYCHAIN_SERVICE       Keychain service name (default: weaver-container-key)
#   PI_RUN_ALLOW_INTERACTIVE_KEY  1 lets the run spend OPENROUTER_API_KEY (no credit limit)
#   PI_RUN_ALLOW_STALE_IMAGE      1 runs an image that was not built from the repo's HEAD
#   PI_IMAGE           image name (default: weaver-pi)
#   PI_RUN_LOG_DIR     where logs go (default: <weaver>/runs)
#   PI_RUN_SETUP       setup command instead of the lockfile default; empty skips setup
#   PI_RUN_PASS_ENV    space-separated extra variable names to forward, e.g. "NPM_TOKEN"
#   PI_RUN_DOCKER_ARGS extra `docker run` arguments, word-split, e.g. "--network host"
#
# Logs per run: <id>.jsonl (Pi event stream) and <id>.stderr.log (Pi diagnostics plus the setup,
# model refresh and gate output between `=== setup` / `=== models` / `=== gate` marker lines; in a
# role run also `=== role` and the read-only check's `=== read-only` lines). A role run's id ends
# in the role: <date>-<repo>-<role>.
#
# The image holds a copy of this repo (gates, router, settings). Before the run starts, the image's
# weaver.commit label (set by scripts/build-image.sh) must equal the repo's HEAD; a mismatch, a
# missing label or weaver.dirty=1 stops the run with the rebuild command.
#
# Exit code: Pi's exit code if it failed, 3 if setup failed, 2 if the gate is red, 4 if a
# read-only role changed the repository, 64 for a wrong call or a missing key, 65 for a missing or
# stale image, else 0.
set -euo pipefail

usage() {
  echo "usage: $0 [-C <repo>] [--role <role>] [--model <provider/id>] [--thinking <level>] [--base <ref>] \"<task>\"" >&2
  exit 64
}
wrong() {
  echo "error: $*" >&2
  usage
}

repo="$PWD"
role="" model="" thinking="" base=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -C)
      [[ $# -ge 2 ]] || usage
      repo="$2"
      shift 2
      ;;
    --role | --model | --thinking | --base)
      [[ $# -ge 2 && -n "${2-}" ]] || wrong "$1 needs a value"
      case "$1" in
        --role) [[ -z "$role" ]] || wrong "--role given twice"; role="$2" ;;
        --model) [[ -z "$model" ]] || wrong "--model given twice"; model="$2" ;;
        --thinking) [[ -z "$thinking" ]] || wrong "--thinking given twice"; thinking="$2" ;;
        --base) [[ -z "$base" ]] || wrong "--base given twice"; base="$2" ;;
      esac
      shift 2
      ;;
    --)
      shift
      break
      ;;
    -?*) wrong "unknown option $1" ;;
    *) break ;;
  esac
done
repo="$(cd "$repo" && pwd -P)"
task="$*"
[[ -n "$task" ]] || usage
weaver_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"

# A role run is checked here with the rules task.sh applies in the container, before any key or
# image is touched. Absent options take the role's defaults.
access=""
if [[ -z "$role" ]]; then
  [[ -z "$model$thinking$base" ]] || wrong "--model, --thinking and --base need --role"
else
  resolved="$(PI_RUN_ROLE="$role" PI_RUN_MODEL="$model" PI_RUN_THINKING="$thinking" PI_RUN_BASE="$base" \
    node "$weaver_dir/scripts/role-args.ts" check)" || usage
  read -r model thinking access base <<<"$resolved"
fi

# The container key. Never printed, never logged, never on a command line.
keychain_service="${PI_RUN_KEYCHAIN_SERVICE:-weaver-container-key}"
keychain_user="${USER:-$(id -un)}"
key="${PI_RUN_OPENROUTER_API_KEY:-}"
if [[ -z "$key" ]] && command -v security >/dev/null 2>&1; then
  key="$(security find-generic-password -a "$keychain_user" -s "$keychain_service" -w 2>/dev/null || true)"
fi
if [[ -z "$key" && "${PI_RUN_ALLOW_INTERACTIVE_KEY:-}" == 1 && -n "${OPENROUTER_API_KEY:-}" ]]; then
  key="$OPENROUTER_API_KEY"
  echo "warning: PI_RUN_ALLOW_INTERACTIVE_KEY=1: this run spends OPENROUTER_API_KEY, which has no credit limit" >&2
fi
if [[ -z "$key" ]]; then
  {
    echo "error: no container key. Store the OpenRouter key with the credit limit in the macOS Keychain:"
    echo "         security add-generic-password -U -a \"$keychain_user\" -s $keychain_service -w"
    echo "       (it asks for the key, so the key stays out of your shell history), or set"
    echo "       PI_RUN_OPENROUTER_API_KEY for this run."
    if [[ -n "${OPENROUTER_API_KEY:-}" ]]; then
      echo "       OPENROUTER_API_KEY is set but not used: the container runs with --approve and that"
      echo "       key has no credit limit. PI_RUN_ALLOW_INTERACTIVE_KEY=1 overrides this."
    fi
  } >&2
  exit 64
fi

image="${PI_IMAGE:-weaver-pi}"

# A stale image runs old gates and old routing without any sign, so it does not run at all.
rebuild="$weaver_dir/scripts/build-image.sh"
if ! labels="$(docker image inspect --format '{{ index .Config.Labels "weaver.commit" }}|{{ index .Config.Labels "weaver.dirty" }}' "$image" 2>/dev/null)"; then
  echo "error: image $image not found (or Docker is not running). Build it: $rebuild" >&2
  exit 65
fi
image_commit="${labels%%|*}"
image_dirty="${labels#*|}"
head_commit="$(git -C "$weaver_dir" rev-parse HEAD 2>/dev/null || true)"
stale=""
if [[ -z "$image_commit" || "$image_commit" == "<no value>" ]]; then
  stale="it has no weaver.commit label (built with plain docker build)"
elif [[ -z "$head_commit" ]]; then
  stale="the commit of $weaver_dir cannot be read"
elif [[ "$image_commit" != "$head_commit" ]]; then
  stale="it was built from ${image_commit:0:7}, the repo is at ${head_commit:0:7}"
elif [[ "$image_dirty" != 0 ]]; then
  stale="it was built from a working tree with uncommitted changes (weaver.dirty=$image_dirty)"
fi
if [[ -n "$stale" ]]; then
  if [[ "${PI_RUN_ALLOW_STALE_IMAGE:-}" == 1 ]]; then
    echo "warning: PI_RUN_ALLOW_STALE_IMAGE=1: running image $image although $stale" >&2
  else
    {
      echo "error: image $image is stale: $stale."
      echo "       Build it again: $rebuild"
      echo "       (PI_RUN_ALLOW_STALE_IMAGE=1 runs it anyway.)"
    } >&2
    exit 65
  fi
elif [[ -n "$(git -C "$weaver_dir" status --porcelain 2>/dev/null)" ]]; then
  echo "note: $weaver_dir has uncommitted changes that are not in image $image" >&2
fi
log_dir="${PI_RUN_LOG_DIR:-$weaver_dir/runs}"
run_id="$(date +%Y%m%d-%H%M%S)-$(basename "$repo")${role:+-$role}"
mkdir -p "$log_dir"

env_args=(-e OPENROUTER_API_KEY)
[[ -n "${PI_RUN_SETUP+set}" ]] && env_args+=(-e PI_RUN_SETUP)
# The role reaches task.sh through the environment, by name; plain runs forward none of it.
if [[ -n "$role" ]]; then
  export PI_RUN_ROLE="$role" PI_RUN_MODEL="$model" PI_RUN_THINKING="$thinking"
  env_args+=(-e PI_RUN_ROLE -e PI_RUN_MODEL -e PI_RUN_THINKING)
  if [[ -n "$base" ]]; then
    export PI_RUN_BASE="$base"
    env_args+=(-e PI_RUN_BASE)
  fi
fi
for name in ${PI_RUN_PASS_ENV:-}; do env_args+=(-e "$name"); done
mounts=(-v "$repo:/workspace" -v weaver-sessions:/sessions)
# An anonymous volume masks the host's node_modules (built for another OS) inside the container.
[[ -f "$repo/package.json" ]] && mounts+=(-v /workspace/node_modules)

# On Linux, run as the host user so files written to /workspace keep the host's ownership and a
# repository owned by another uid stays writable. Docker Desktop on macOS maps ownership itself.
user_args=()
[[ "$(uname -s)" == Linux ]] && user_args=(--user "$(id -u):$(id -g)")

echo "run $run_id: $repo"
set +e
# The key reaches docker through its environment, not its command line.
# shellcheck disable=SC2086 # PI_RUN_DOCKER_ARGS is split into words on purpose.
OPENROUTER_API_KEY="$key" docker run --rm ${user_args[@]+"${user_args[@]}"} "${mounts[@]}" "${env_args[@]}" --add-host=host.docker.internal:host-gateway ${PI_RUN_DOCKER_ARGS:-} \
  --entrypoint /home/node/dev/weaver/docker/task.sh "$image" "$task" \
  >"$log_dir/$run_id.jsonl" 2>"$log_dir/$run_id.stderr.log"
status=$?
set -e

role_note="${role:+ (role $role, model $model, thinking $thinking)}"
case "$status" in
  0) echo "result: ok$role_note" ;;
  2) echo "result: gate red after the run$role_note" ;;
  3) echo "result: setup failed$role_note" ;;
  *)
    if [[ "$status" == 4 && "$access" == read-only ]]; then
      echo "result: read-only role changed the repository$role_note"
    else
      echo "result: pi failed (exit $status)$role_note"
    fi
    ;;
esac
grep -E '^=== (setup|models|gate|read-only) exit' "$log_dir/$run_id.stderr.log" | sed 's/^=== /        /' || true
echo "logs:   $log_dir/$run_id.jsonl, $run_id.stderr.log"
echo "changed files:"
git -C "$repo" status --short 2>/dev/null | sed 's/^/  /' || echo "  (not a git repository)"
exit "$status"
