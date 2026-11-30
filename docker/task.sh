#!/usr/bin/env bash
# In-container runner used by docker/pi-run.sh: install dependencies, refresh the OpenRouter
# model list, run Pi headless, run the gate once more as an independent check.
#
#   task.sh "<task>"
#
# With PI_RUN_ROLE set (pi-run.sh --role), Pi runs that role: scripts/role-args.ts builds Pi's
# arguments from PI_RUN_ROLE, PI_RUN_MODEL, PI_RUN_THINKING and PI_RUN_BASE with the rules of
# extensions/lib/role-run.ts. Read-only roles (scout, planner, reviewer) skip the gate; HEAD and
# the tracked files are compared before and after their run instead. scout, planner and worker get
# the knowledge base's tools; while it does not answer, Pi runs without them (no check needed here,
# docs/research/qmd-kb.md, Q3).
#
# stdout carries only Pi's JSONL event stream. Setup, model refresh and gate output go to stderr
# between `=== setup`/`=== models`/`=== gate` marker lines, which pi-run.sh stores as <id>.stderr.log.
# A role run adds `=== role: <role> model: <provider/id> thinking: <level>` and, for read-only
# roles, the `=== read-only` lines; never the task or a prompt.
# Exit code: 4 if a read-only role moved HEAD or changed a tracked file, else Pi's exit code if it
# failed, 3 if setup failed, 2 if the gate is red, 64 if the role run cannot be built, else 0.
set -uo pipefail

task="$1"
weaver=/home/node/dev/weaver
role="${PI_RUN_ROLE-}"
cd /workspace

# A role run is built before the setup, so a wrong call costs nothing. Pi's arguments come
# NUL-separated, so multi-line prompts survive; this loop works in bash 3.2.
pi_args=()
read_only=""
if [[ -n "$role" ]]; then
  role_dir="$(mktemp -d)"
  resolved="$(node "$weaver/scripts/role-args.ts" check)" || exit 64
  read -r model thinking access _ <<<"$resolved"
  node "$weaver/scripts/role-args.ts" args "$task" >"$role_dir/args" || exit 64
  while IFS= read -r -d '' arg; do pi_args+=("$arg"); done <"$role_dir/args"
  [[ "$access" == read-only ]] && read_only=1
fi

# Dependencies live in the container (UV_PROJECT_ENVIRONMENT, masked node_modules, the pnpm store
# in HOME), so the host's .venv and node_modules are neither used nor modified.
setup="${PI_RUN_SETUP-}"
if [[ -z "${PI_RUN_SETUP+set}" ]]; then
  if [[ -f pnpm-lock.yaml ]]; then setup="pnpm install --frozen-lockfile"
  elif [[ -f uv.lock ]]; then setup="uv sync --frozen"
  fi
fi
if [[ -n "$setup" ]]; then
  echo "=== setup: $setup" >&2
  bash -c "$setup" >&2
  setup_status=$?
  echo "=== setup exit: $setup_status" >&2
  [[ $setup_status -eq 0 ]] || exit 3
fi

# `pi -p` and JSON mode use the last saved model list, and a fresh container has none. This
# fetches the list the key may use, which reflects OpenRouter guardrails such as ZDR.
echo "=== models: pi update --models" >&2
timeout 60 pi update --models >&2
echo "=== models exit: $?" >&2

if [[ -z "$role" ]]; then
  pi --mode json --approve --session-dir /sessions "$task"
  pi_status=$?
else
  echo "=== role: $role model: $model thinking: $thinking" >&2
  [[ -z "$read_only" ]] || node "$weaver/scripts/role-args.ts" snapshot "$role_dir/before.json"
  pi ${pi_args[@]+"${pi_args[@]}"}
  pi_status=$?
fi

# Role runs never commit; a read-only role must not change HEAD or a tracked file either.
read_only_status=0
if [[ -n "$read_only" ]]; then
  node "$weaver/scripts/role-args.ts" compare "$role_dir/before.json"
  read_only_status=$?
fi

# The gate checks what a writer changed: the worker and plain runs.
gate_status=0
if [[ -z "$read_only" && -f .pi/gate.json ]]; then
  command="$(node -e 'console.log(require("/workspace/.pi/gate.json").command)')"
  echo "=== gate: $command" >&2
  bash -c "$command" >&2
  gate_status=$?
  echo "=== gate exit: $gate_status" >&2
fi

if [[ $read_only_status -eq 4 ]]; then exit 4; fi
if [[ $pi_status -ne 0 ]]; then exit "$pi_status"; fi
if [[ $read_only_status -ne 0 ]]; then exit "$read_only_status"; fi
if [[ $gate_status -ne 0 ]]; then exit 2; fi
exit 0
