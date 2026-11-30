# Task: role runs for headless `pi-run.sh` (pecker-nest)

Written by the planning chat on 30 November 2026 against `main` at `b07f9d3`. Claude Code does this task; nest is never built with nest. This brief is the first commit of its pull request (draft, branch `feat/role-runs`). Continue on that branch and turn the draft into a normal pull request when the acceptance checks below pass.

Pull request #23 renames the repository to weaver (`~/dev/weaver`, `davidkutt/weaver-coding-agent`). If it has been merged when you start, merge `main` into this branch (no rebase: the brief commit is already pushed) and use the new names in everything you write. If it is still open, keep the current names.

Read first: `docker/pi-run.sh`, `docker/task.sh`, `docker/Dockerfile.pi`, `scripts/build-image.sh`, `test/pi-run.test.ts`, `test/e2e/docker.ts`, `test/e2e/mock-openrouter.ts`, `agent/settings.json`, `agent/agents/*.md`, `prompts/review.md`, `extensions/router.ts`, `extensions/lib/worktree.ts`, `docs/RUNBOOK.md` (M6), `docs/HOW-TO-USE.md` (the default loop), and Pi's own docs in `node_modules/@earendil-works/pi-coding-agent/docs/`: `cli.md`, `json.md`, `prompt-templates.md`.

## Goal

A caller outside Pi, such as David's orchestrator, starts nest headless for one role with a model and thinking level it chooses: a scout to find facts, a planner, a worker, a reviewer. Today `docker/pi-run.sh` always starts the router (`router/escalate`: Flash with escalation), so a caller can choose neither the role nor the model.

Add a role mode to `pi-run.sh`. The plain mode (`pi-run.sh "<task>"`) stays exactly as it is.

## What we know

| Fact | Source |
| --- | --- |
| `pi-run.sh` mounts only the repository at `/workspace`, runs `docker/task.sh` in the image, which runs `pi --mode json --approve --session-dir /sessions "$task"` and then the gate command once more. Exit codes: Pi's own on failure, 2 gate red, 3 setup failed, 64 wrong call or missing key, 65 missing or stale image. | `docker/pi-run.sh`, `docker/task.sh` |
| `agent/settings.json` sets `defaultProvider: router`, `defaultModel: escalate` and lists the allowed models in `enabledModels` (Flash, GLM 5.3, Kimi K3.1 Pro, all on OpenRouter). | `agent/settings.json` |
| The router only acts while `router/escalate` is the selected model (`selected()` in `router.ts`). An explicit `--model openrouter/...` should bypass it; verify. | `extensions/router.ts` |
| Pi 1.5.0 takes `--model <provider/id>` (exact or fuzzy, optional `:<thinking>` suffix), `--provider`, `--thinking off\|minimal\|low\|medium\|high\|xhigh\|max` (overrides the suffix, clamped to the model), `--tools a,b,c` (plain names replace the whole selection), `--system-prompt <text\|path>` (replaces the default system prompt), `--append-system-prompt` (repeatable), `--no-skills`, `--no-context-files`. | Pi `docs/cli.md`, 1.5.0, read 30.11.2026 |
| In JSON mode the stream ends with `agent_end` (the messages) and `agent_settled`. | Pi `docs/json.md` |
| Prompt templates expand when typed in the editor. The docs do not say whether `/review main` passed as a command-line argument in JSON mode expands. | Pi `docs/prompt-templates.md` (needs a check) |
| Role files carry `model`, `thinking`, `tools`, `systemPromptMode`, `inheritProjectContext`, `inheritSkills`. `watchdog_diff` and `contact_supervisor` come from pi-subagents and exist only inside subagent runs. | `agent/agents/*.md`, pi-subagents `docs/agents.md` |
| `worker.md` already says what to do when `contact_supervisor` is unavailable: stop and report the question. | `agent/agents/worker.md` |
| The review before every pull request runs `/review` on Kimi K3.1 Pro (loop step 4), because Kimi found the shipped bug that Flash missed and GLM played down. | `docs/HOW-TO-USE.md` |
| pi-subagents' `subagent` tool takes `agent`, `task` and `model` (`provider/id:thinking`) per call. | pi-subagents `docs/tool-reference.md`, 0.87.0 |

## Interface

```text
docker/pi-run.sh [-C <repo>] [--role <role>] [--model <provider/id>] [--thinking <level>] [--base <ref>] "<task>"
```

| Option | Rule |
| --- | --- |
| no `--role` | Plain mode, unchanged. `--model`, `--thinking` or `--base` without `--role` is a wrong call (64). |
| `--role` | `scout`, `planner`, `worker` (from `agent/agents/<role>.md`) or `reviewer` (from `prompts/review.md`, see below). Anything else: 64. |
| `--model` | Exact `provider/id` from `enabledModels` in `agent/settings.json`, without `router/escalate`. Anything else: 64, and the message lists the allowed ids. Default: the role file's `model`; for `reviewer`, Kimi K3.1 Pro (loop step 4). |
| `--thinking` | One of Pi's levels. Default: the role file's `thinking`; `max` for `reviewer`. |
| `--base` | Only with `--role reviewer`; the ref the review compares against. Default `main`. Validate it (for example with `git check-ref-format --allow-onelevel`), because it ends up in the prompt. |
| `"<task>"` | One argument, as today. |

The options reach the container as environment variables (`PI_RUN_ROLE`, `PI_RUN_MODEL`, `PI_RUN_THINKING`, `PI_RUN_BASE`), passed by name with `-e` like `PI_RUN_SETUP`. `task.sh "<task>"` keeps its signature. Usage errors come first, then the key check, then the image check, so the existing order tests stay valid.

## Behaviour in the container

1. Setup and `pi update --models` as today.
2. A pure function in `extensions/lib/role-run.ts` (unit-tested) builds Pi's arguments; a thin `scripts/role-args.ts` prints them NUL-separated and `task.sh` reads them with `while IFS= read -r -d ''`, which works in bash 3.2. No new dependency: parse the role frontmatter with a small parser for the `key: value` lines these files use.
3. Arguments for every role: `--mode json --approve --session-dir /sessions --model <provider/id> --thinking <level>`.
4. `scout`, `planner`, `worker`: the role file's body as `--system-prompt` (the files use `systemPromptMode: replace`), `--tools` from the frontmatter without the pi-subagents-only tools (`watchdog_diff`, `contact_supervisor`), `--no-skills` unless `inheritSkills: true`. Context files stay on (`inheritProjectContext: true`). The caller's task is the user message.
5. `reviewer`: the expanded `prompts/review.md` with the base ref, followed by the caller's task under a heading such as `Task the change was made for:`. Tools: `read,grep,find,ls,bash`, never `edit` or `write`. Pi's normal system prompt. If Pi expands `/review <base>` from the command line in JSON mode (check it against the mock), use that instead of expanding the template yourself. Pick one way, not both.
6. Read-only roles (`scout`, `planner`, `reviewer`): record `git rev-parse HEAD` and the tracked part of `git status --porcelain` before and after the run. A changed `HEAD` or a changed tracked file means exit 4 with the paths. New untracked files only give a warning with the paths, because the check command in `/review` can leave caches behind.
7. The gate runs after `worker` and after plain runs, as today. Read-only roles skip it.
8. One marker line on stderr: `=== role: <role> model: <provider/id> thinking: <level>`. Never the prompt or the task text.

On the host, `pi-run.sh` adds the role to the run id (`<date>-<repo>-<role>`), prints the role and model in the result line, and maps exit 4 to `result: read-only role changed the repository`.

Role runs never commit or push. The worker leaves its changes in the working tree, the caller commits. The safety gate keeps blocking `git push` and `gh pr merge/review/comment` as before.

## Steps

One commit per step, tests first.

1. This brief.
2. `extensions/lib/role-run.ts` with unit tests in `test/role-run.test.ts`: frontmatter parsing, the model allowlist read from `agent/settings.json`, thinking levels, base ref validation, the tool mapping, the review prompt, and the complete argument list pinned per role.
3. `pi-run.sh`: options, environment forwarding, run id, exit 4. Tests in `test/pi-run.test.ts` with the fake `docker` the file already uses: every wrong call gives 64, the variables reach `docker run`, plain mode unchanged.
4. `task.sh` role mode through `scripts/role-args.ts`, the read-only check and the gate only for writers. Extend `test/e2e/docker.ts` and, where needed, the mock so it records the requested model, the reasoning setting, the system prompt and the declared tools. One mock run per role: the caller's model and level arrive (or the defaults), the role prompt or review prompt is the one sent, read-only roles never declare `edit` or `write`, a scripted write in a read-only role ends with exit 4, and the plain run behaves as before.
5. Docs: `README.md` (layout tree and the `docker/` line), `docs/RUNBOOK.md` M6 (German, role runs with commands in bash and fish as `AGENTS.md` asks), a dated update in `docs/v1-notes.md` with "Getestet" and "Nicht getestet", and a decision in the "Entschieden" part of `docs/RUNBOOK.md`: role runs take models only from `enabledModels`, the reviewer role is `/review` on Kimi K3.1 Pro by default (30.11.2026).

## Acceptance

- `npm ci && npm run check && npm run e2e` green, and `scripts/build-image.sh && npm run e2e:docker` green (say so in the pull request if Docker is not available).
- Plain `pi-run.sh "<task>"` behaves as before; the existing tests pass unchanged.
- Each role, in a mock run: the right model and level, the right prompt, the right tools, no `edit` or `write` for read-only roles, exit 64 for a model outside `enabledModels`, exit 4 for a write in a read-only role.
- No new dependency, scripts run under macOS bash 3.2, no machine-specific path, logs hold counts and paths only.
- David's live check, not yours: one real run per role on a small repository with the container key.

## Out of scope

- No change to `agent/agents/*.md`, to models, thinking defaults, router thresholds or the routing in `agent/models.json`.
- No result file. The caller reads the JSONL (`agent_end`).
- The route through pi-subagents' `subagent` tool with a `model` per call: considered and rejected, because the main model would have to make that call, which costs tokens and is not deterministic.

## Ask David, do not decide

- If Pi still appends `agent/APPEND_SYSTEM.md` when `--system-prompt` replaces the system prompt: keep it for role runs (the global working principles) or leave it out? Record what you find in `docs/v1-notes.md` and ask.
- Anything this brief gets wrong about Pi or pi-subagents once you have read the installed sources: say so in the pull request instead of working around it.
