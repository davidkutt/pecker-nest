# Task: weaver-review reads role runs

Written on 1 December 2026 against `main` at `25fa3f9`. Claude Code does this task; weaver is never built with weaver. This brief is the first commit of its pull request (draft, its own short-lived branch). Turn the draft into a normal pull request when the acceptance checks below pass. David merges.

Read first: `scripts/weaver-review.ts`, `scripts/session-report.ts`, `scripts/field-note.ts`, `skills/weaver-review/SKILL.md`, `docs/tasks/weaver-review.md`, `docs/tasks/role-runs.md`, `docker/pi-run.sh`, `docker/task.sh`, `extensions/lib/role-run.ts`, `scripts/role-args.ts`, `test/weaver-review.test.ts`, `test/session-report.test.ts`, `test/pi-run.test.ts`, `test/e2e/docker.ts`, and Pi's own docs in `node_modules/@earendil-works/pi-coding-agent/docs/`: `json.md` and whatever describes session files and `--session-dir`.

## Goal

David's orchestrator drives weaver headless through role runs (`pi-run.sh --role …`, `docs/tasks/role-runs.md`): one scout, one planner, then worker and reviewer runs per task, until a pull request stands. After every such pull request it wants a review with `weaver-review`, so that problems land on the six levers and `patterns` counts them like every other review.

Today that review stops with "Cannot review" every time: `collect` only finds Pi sessions on the host, and role runs leave none there. Make `collect`, `session-report.ts` and the skill read role runs, so that a review of a role-run pull request has the same facts as one of a supervised session.

## What we know

| Fact | Source |
| --- | --- |
| `collect` lists sessions with `sessionFiles(repoRoot)`: `~/.pi/agent/sessions/--<cwd>--/*.jsonl` on the host, filtered by the review window. Without one it aborts ("no Pi session of this repository overlaps the window"). | `scripts/weaver-review.ts` (`piSessions`, `assess`), `scripts/session-report.ts` (`sessionsDir`, `encodeCwd`, `sessionFiles`) |
| Role runs and plain runs run Pi in the container with `--session-dir /sessions`, the volume `weaver-sessions`. The folder is flat: sessions of every repository lie side by side. | `docker/task.sh`, `extensions/lib/role-run.ts` (`SESSION_DIR`) |
| The repository is always mounted at `/workspace`, so the session's `cwd` is `/workspace` for every run of every repository. | `docker/pi-run.sh` (`mounts`) |
| `pi-run.sh` writes `<run_id>.jsonl` (Pi's JSON event stream, stdout) and `<run_id>.stderr.log` (the `=== setup`, `=== models`, `=== role`, `=== read-only` and `=== gate` marker lines) to `PI_RUN_LOG_DIR`, default `<weaver>/runs`. `run_id` is `<YYYYmmdd-HHMMSS>-<basename of the repository>-<role>`. | `docker/pi-run.sh` |
| The `=== role:` line names role, model and thinking level; `=== gate exit: <n>` and the read-only check give the outcome. | `docker/task.sh` |
| On Docker Desktop for macOS a named volume lives inside Docker's VM; the host has no path to `/sessions`. Reading it needs `docker run` with the volume. | Docker Desktop (verify) |
| The JSON stream starts with a `session` line that holds the session id. Whether the session file's name contains that id, and whether the stream alone carries everything `session-report.ts` reads (tool calls and results, failed edits, gate rounds), is not checked yet. | Pi `docs/json.md` (needs a check against the installed Pi) |
| Role runs pass an explicit `--model`, so the router's switches do not apply; the session report's router part stays empty for them. | `docs/tasks/role-runs.md`, `extensions/router.ts` |
| The orchestrator sets `PI_RUN_LOG_DIR` to a folder of its own per job, and runs every role in its own clone of the target repository whose folder is named `workspace`. Its run ids are therefore `<date>-workspace-<role>` for every repository: `collect` cannot tell its runs apart by name. | David's orchestrator (private repository: do not name its files or paths in weaver) |
| The orchestrator's clone has `origin` on GitHub and is at the pull request's head after it pushed, so `collect --cwd <clone> --pr <n>` finds the pull request, the branch point and the local check. | David's orchestrator; `collect` already takes `--cwd` |
| The orchestrator knows per job the role, model, thinking level, task, round and start and end time, and per run the brief, the tasks, the rounds per task, its switches to stronger models with the reason, gate results and reviewer verdicts. It hands these to the review itself; `collect` only has to read weaver's own logs. | David's orchestrator |

## Proposal

1. **Role runs keep their session file next to their logs.** The session file is the record `session-report.ts` already reads, and the volume is out of reach from the host. Recommended: for a role run, `pi-run.sh` also mounts the log folder and `task.sh` points Pi's session folder at `<log dir>/<run_id>.session/`, so the file lands beside `<run_id>.jsonl`. Plain runs keep `/sessions` as they are. If you find that the event stream alone carries everything `session-report.ts` needs, say so and propose reading the stream instead; that would leave `docker/` untouched.
2. **`collect` takes role-run log folders from the caller:** `--role-logs <dir>`, repeatable, searched recursively for `*.stderr.log` with a `=== role:` line and a matching `<run_id>.jsonl`. Without the option it looks in `<weaver>/runs` and keeps the runs whose id names the repository's folder (role runs started by hand against `~/dev/<repo>`).
3. **A role run is listed like a session:** file, role, model, thinking level, start and end, the pull request's commits during it, edits, gate result and exit, in its own table "Role runs in the window", also in `--json`. Role runs given with `--role-logs` count as confirmed by the caller: the skill does not ask David which ones belong.
4. **One origin for role runs.** A role-run pull request uses several models on purpose (planner, worker, reviewer, a stronger worker after a few rounds), and its models come from the caller, not from weaver's router. Recommended: a third origin `--from role-runs`, with `"from":"role-runs"` in the record, so that `patterns` can keep role runs apart from supervised sessions. David decides (see below).
5. **The skill can run headless.** The orchestrator will start a fresh Claude session with `/weaver-review` and hand it the pull request, the task (its brief and task list), the role-log folder, the working copy and its own facts (rounds, switches, verdicts). With all inputs given, the skill asks nothing and goes on; with one missing, it stops as today. It still writes no file: the orchestrator saves the review after David's yes.

## Steps

One commit per step, tests first.

1. This brief.
2. If you take proposal 1: `pi-run.sh` and `task.sh` keep the role run's session file next to its logs. Tests in `test/pi-run.test.ts` with the fake `docker` already there, and a mock run in `test/e2e/docker.ts`: the session file appears beside `<run_id>.jsonl`, plain runs are unchanged, read-only roles still end with exit 4 when they write, and the log folder mount does not count as a change to the repository.
3. `scripts/weaver-review.ts`: `--role-logs`, the search, the pairing of stream, stderr log and session file, the window filter, the new table, `--json`, `assess` for the new origin (abort when no role run overlaps the window; Cursor's checks stay), `toRecord` and `countPatterns` for the new origin. Unit tests in `test/weaver-review.test.ts` with small synthetic files built after Pi's docs: a role run inside the window, one outside it, a plain run without `=== role:`, a missing session file, a stream that ends without `agent_end`.
4. `scripts/session-report.ts` takes role-run session files (and states the role and the caller's model instead of router switches). Tests in `test/session-report.test.ts`.
5. `skills/weaver-review/SKILL.md`: role runs in "Inputs", "Facts" and "What happened in the session", the headless path, the caller's facts as the source for interventions (its grants and switches to stronger models), the record's new origin.
6. Docs: `README.md` (layout tree if it changes), `docs/RUNBOOK.md` (German; role-run reviews with commands in bash and fish), a dated update in `docs/v1-notes.md` with "Getestet" and "Nicht getestet", a decision in the "Entschieden" table of `docs/RUNBOOK.md` for the origin name, and an entry in `docs/HOW-TO-USE.md` if it helps the person driving weaver.

## Acceptance

- `npm ci && npm run check && npm run e2e` green; with a change to `docker/`, also `scripts/build-image.sh && npm run e2e:docker` (say so in the pull request if Docker is not available).
- `collect --from role-runs --role-logs <dir> --cwd <clone> --pr <n>` lists the role runs in the window and does not abort for missing host sessions; the plain weaver and Cursor paths and their tests are unchanged.
- `session-report.ts` gives tools, failed edits, loops and gates for a role run's session file.
- `patterns` reads a record with the new origin and keeps counting the old ones.
- Logs, tables and records hold counts and paths only: no prompt, no file content, no command output, no key. No new dependency, scripts run under macOS bash 3.2, no machine-specific path.
- David's live check, not yours: a role-run pull request of his orchestrator, then `collect` and `/weaver-review` on it.

## Out of scope

- Writing the review file or `fixes.jsonl`: the orchestrator does that after David's yes.
- The orchestrator's side (starting the review, saving it, the guide proposals). It is built in the orchestrator's repository once this is merged.
- Models, thinking levels, router thresholds, `agent/agents/*.md`, `agent/models.json`.
- Reading the `weaver-sessions` volume through Docker at review time.

## Ask David, do not decide

- The origin's name: `role-runs` (recommended, neutral for any caller), `weaver` with a flag, or another name.
- If the event stream turns out to carry everything `session-report.ts` needs: read the stream and leave `docker/` alone, or keep the session file anyway.
- Anything this brief gets wrong about Pi or the logs once you have read the installed sources: say so in the pull request instead of working around it.

## When you are done: what David runs on his Mac

David needs this from you, at the end of the pull request description and again in your last message: the exact commands he runs locally after merging, in that order, one line each on why, bash first and fish second where they differ (`AGENTS.md`). List only what this change really needs. Check at least these:

1. Update the checkout: `git -C ~/dev/weaver pull` (the same in bash and fish).
2. If `docker/` or the image changed: `~/dev/weaver/scripts/build-image.sh`. Otherwise every role run stops with exit 65 (stale image).
3. If a skill was added or renamed: `~/dev/weaver/scripts/link.sh --claude`. A changed `SKILL.md` comes through the existing link.
4. The checks: `~/dev/weaver/scripts/doctor.sh --repo <repo>`, and the orchestrator's own `doctor`, which compares the image with weaver's HEAD.
5. The live check with full commands and placeholders: `collect` with `--role-logs`, `--cwd` and `--pr` on a finished role-run pull request, then `/weaver-review` on it.
6. For the orchestrator: a short block David can hand to its next session, which builds the run evaluation on top of this: the final flags of `collect` for role runs, its exit codes, the `--json` fields for role runs, the origin name and how the skill is started headless.
