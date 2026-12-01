---
name: weaver-review
description: Review one pull request that weaver (Pi, in a supervised session or in role runs a caller drove headless) or Cursor's agent built - whether it met the task, what went badly, and which of six levers of the setup to change, with several fixes per problem. Use when David, or a caller he set up, asks for a review of a PR.
argument-hint: "<PR number or URL> [--from cursor|role-runs], then the task as David gave it to the agent"
disable-model-invocation: true
---

# Review a pull request

You review the setup around the agent, not the model: what made the work go well or badly, and where David can change it. One pull request, one agent: weaver in a supervised session, weaver in role runs that one caller drove (scout, planner, worker and reviewer runs of `docker/pi-run.sh --role`, on several models on purpose), or one model in Cursor. You report to David, or to the caller that started you headless. You never comment on, approve, merge or close a pull request, and you write no file: Pi's safety gate and the Cursor adapter refuse writes to `~/dev/weaver` anyway. David saves the review, or the caller saves it after David's yes.

The reviewer is always Claude, so that reviews stay comparable. If David built a Cursor PR with the same Claude model, say so in the header: that review grades its own model. The review is in English.

Commands: `/weaver-review` in Cursor and Claude Code. Not in Pi, where weaver's own models would grade weaver's work; `scripts/link.sh` does not link this skill for Pi. The commands below are the same in bash, zsh and fish.

## 1. Inputs

David gives the pull request with the command (number or URL; without one, the pull request of the current branch) and the task as he gave it to the agent, pasted. The origin is weaver unless he adds `--from cursor` or `--from role-runs`; `--from weaver` says the same as no `--from`. If the task is missing, ask for it in one line and wait. Never put a pull request down to Cursor without `--from cursor`, or to role runs without `--from role-runs`. If the task names a brief (for example `docs/tasks/<name>.md` or `docs/milestones/M1.md`), read it and take its acceptance checks.

**Role runs** (`--from role-runs`): the caller that drove them hands over, besides the pull request:

- the task: its brief and its task list;
- the role-log folder(s) with the runs' `<run_id>.jsonl` and `<run_id>.stderr.log`;
- the working copy the runs worked in, at the pull request's head;
- its own facts: per run the role, model, thinking level, task and round; its switches to stronger models with the reason; gate results; reviewer verdicts; anything it granted beyond the defaults.

**Headless:** a caller can start a fresh session with `/weaver-review` and hand over all of these inputs. Then ask nothing and go on: wherever this skill says "ask David" or "David confirms", follow the rule given there for role runs, or put the point into the review's Notes. With one input missing, stop and name it, as when David is there.

## 2. Facts

In the product repository, run `node ~/dev/weaver/scripts/weaver-review.ts collect --pr <pr>`, with `--from cursor` if David gave it and `--since <date>` if he named a start, and once more with `--json`. The script reads the pull request with `gh`, proposes the window (from the commit the branch left `main` at to the last commit), lists the Pi sessions in it, sums up the Cursor adapter's records, and reads CI, the local checkout and the configuration under test.

For role runs: `node ~/dev/weaver/scripts/weaver-review.ts collect --from role-runs --role-logs <folder> --cwd <working copy> --pr <pr>`, one `--role-logs` per folder, and once more with `--json`. It lists the role runs in the window instead of host sessions: stream, role, model, thinking level, start and end, PR commits made during it, edits, gate exit, read-only exit, and whether Pi finished. Without `--role-logs` it finds only runs whose id names the repository's folder (role runs David started by hand).

- **"Cannot review"** (exit code 1): stop. Show David the reasons as printed and what would fix each. Never review with an input missing. If it stops because no Pi session overlaps the window and David gave no `--from`, ask him in one line whether Cursor did the work or role runs did; if yes, run `collect` again with `--from cursor` or `--from role-runs`.
- **Sessions:** show David the window and the Pi sessions (file, start and end, PR commits made during it, edits). Ask which belong to this pull request. A session without PR commits is often planning, or another pull request. If David names another start, run `collect` again with `--since`. Role runs from `--role-logs` are confirmed by the caller: do not ask which belong. Role runs found by name only are not; ask David as for sessions.
- **Other agent:** a warning about Cursor turns or Pi sessions that changed files means you ask David whether another agent worked on this pull request. If yes, stop: one PR, one model. If it was supervision beside weaver, or an intervention logged in the field note, go on and count interventions as interventions. For role runs, one PR, one caller: several models are the point, a second agent is not. Headless, name the warning in Notes and go on; the caller's facts say whether it was an intervention.
- **Role runs Pi did not finish** (the stream ends without `agent_end`): their numbers are partial. Say so in Notes.
- **Configuration:** copy the `Config under test` line as it is. Put the warnings about uncommitted or newer weaver commits into the header: the numbers are then not comparable with other reviews.

## 3. What happened in the session

- **weaver:** run `node ~/dev/weaver/scripts/session-report.ts <confirmed session files>`, and once with `--json`. Use the prompts (how often David steered), models and cost, the router ("Outcome of the switches", "Fallbacks at request time"), providers, tools (failed edits, loops), gates (runs, repair rounds, hand-backs, weakened-test check) and safety blocks.
- **Role runs:** run the `Session report` line `collect` printed (`session-report.ts` with the runs' streams), and once with `--json`. It reads each `<run_id>.jsonl` like a session and names per run the role, the model and thinking level the caller chose, the gate exit and the read-only exit (4: a read-only role changed the repository). Use models and cost, providers, tools (failed edits, loops), gates (the worker's repair rounds inside Pi, then the independent gate exit) and safety blocks. The router part stays empty: the caller picks the models. Rounds per task, switches to stronger models with their reason, and reviewer verdicts come from the caller's facts; its switches and grants count as interventions, as David's steering does in a supervised session.
- **Cursor:** use the adapter's numbers from the facts (gate runs, repair rounds, hand-backs, weakened-test findings, blocks). Ask David for the model he used and for the path of the conversation's transcript (Cursor hands it to hooks as `transcript_path`), and count tool calls, failed edits and repeated calls in it yourself.
- **Raw logs:** to find a cause you may read the Pi session files, the role runs' streams and Cursor's transcript on this machine. Quote at most five lines in your review, never a prompt, a secret or a key, and put only your own words into the record.
- **Field note:** if the facts name an open field note, read its Interventions table. Interventions measure how much help the agent needed; they are not its output.
- **David's commits:** commits outside the confirmed sessions count as David's, not the agent's.

## 4. Final gate state

For a Cursor pull request with adapter records, the adapter's last result is the final state. Otherwise take CI from the facts: green or red is final. For role runs the worker runs' gate exits are history, not the final state. If CI still runs or there is none and the facts say the check can be repeated locally, run the check command of `.pi/gate.json` and record the exit code and at most five lines of the end of its output.

## 5. Outcome and problems

Read the diff (`gh pr diff <pr>`). If the facts warn about a large diff, read the files that matter and list the ones you saw only in the `--stat`. Go through the acceptance checks one by one: met, not met or unknown, each with its evidence. Then note every problem with its evidence: bugs, weakened or skipped tests, broken rules of the repository's `AGENTS.md` or `CLAUDE.md`, scope creep, missing tests, needless cost.

Every problem needs evidence: a `path:line` in the diff, a number from the session report or the adapter, or a gate round. Without evidence it is not listed. Run `node ~/dev/weaver/scripts/weaver-review.ts patterns --last 20` to see whether a problem recurs or a fix did not work, and say so; for role runs also with `--from role-runs`.

## 6. Put each problem down to one lever

| Lever | weaver | Cursor |
| --- | --- | --- |
| Config | model per role, thinking level, router thresholds, compaction, MCP servers on or off | model and effort |
| Instructions | system prompt (`agent/APPEND_SYSTEM.md`), `AGENTS.md`, skills, prompts, subagent roles, knowledge base content | rules, `AGENTS.md`, skills |
| Harness code | router, quality gate, safety gate and protect logic, the tools the agent gets (`extensions/`) | the adapter's hooks (`cursor/`), only partly adjustable |
| Target repository | code, tests, structure and docs of the product, `.pi/gate.json`, `.pi/protect.json` | the same |
| Task | how precisely David worded the task and how big he cut it, his steering during the session | the same |
| Environment | provider errors, network, container, local tools, a reachable knowledge base | the same, without the container |

- The kind of cause decides, not where the file lies. The `AGENTS.md` of the product and the knowledge base's content are instructions: text the model reads. Router thresholds and MCP servers on or off are config: values without logic of their own.
- For role runs the caller is part of the setup: its model per role and its rule for switching to a stronger model are config, its brief and task list are the task, and how it starts runs, counts rounds and hands results on is harness code. A fix there lives in the caller's repository; describe it without naming that repository's files.
- Exactly one lever per problem: the one where a fix is cheapest and lasts longest. Name contributing levers in one sentence.
- A problem without a clear cause, such as a model limit or a one-off, goes under **Observe** and gets no fix yet. A fix is due once it turns up in several pull requests; `patterns` shows that.
- Give each problem a tag from `TAGS` in `~/dev/weaver/scripts/weaver-review.ts`. If none fits, propose a short kebab-case tag and mark it new; David adds it to the list or maps it.
- For each problem give several concrete fixes within its lever (a new skill, one more rule, a config change, a test, a better cut task), each with effort S, M or L and benefit low, medium or high. Mark one as recommended; the choice is David's. Models, thinking levels, routing and router thresholds are David's decisions: propose, never decide. Never propose to weaken a gate, the harness protection or the weakened-test check.
- A lever where everything went well gets one line saying so. Do not invent problems.

## 7. The review

Print the review in this order, in English, so David can copy it whole:

````markdown
# weaver review: <repo> #<pr> · <YYYY-MM-DD>

- Pull request: <url> · origin: weaver | role runs (<roles and models>) | Cursor (<model>) · reviewer: Claude (<model>)
- Config under test: <the line from collect>
- Window: <start> → <end> (<source>) · sessions: <files, role-run streams, or "Cursor conversation">
- Notes: <warnings, self-review, interventions: count (for role runs: the caller's switches and grants)>

## Outcome

Task met: yes | partly | no. <one sentence>

| Acceptance check | Status | Evidence |
| --- | --- | --- |

<what went badly, two or three sentences>

## Problems

| # | Problem | Evidence | Lever | Tag |
| --- | --- | --- | --- | --- |

### 1. <problem>

Lever: <lever>. <contributing levers, one sentence, if any>

| Fix | Effort | Benefit |
| --- | --- | --- |
| **<fix>** (recommended) | S | high |
| <fix> | M | medium |

## Levers without findings

- <lever>: <one line>

## Observe

- <tag>: <what, with evidence> (<n> PRs so far)

## Record

```weaver-review
{"kind":"review","date":"<YYYY-MM-DD>","repo":"<repo>","pr":<n>,"from":"weaver|cursor|role-runs","weaverCommit":"<commit from the config line>","reviewer":"Claude <model>","taskMet":"yes|partly|no","findings":[{"lever":"<lever id>","tag":"<tag>"}],"observe":[{"tag":"<tag>"}]}
```
````

The record is one JSON line with ids only, no text: lever ids are `config`, `instructions`, `harness`, `target-repo`, `task`, `environment`; `from` is the origin (`role-runs` for role runs). `patterns` reads it, and `patterns --from <origin>` counts one origin.

Headless, stop after the review: the caller saves it after David's yes. Otherwise tell David how to save it, with the file name filled in: copy the review, then run (the same in bash and fish)

```bash
mkdir -p ~/dev/weaver/field-notes/reviews
pbpaste > ~/dev/weaver/field-notes/reviews/<YYYY-MM-DD>-<repo>-pr<n>.md
```

When David later says he applied a fix for a tag, give him the line that records it, for example (the same in bash and fish)

```bash
echo '{"kind":"fix","date":"<YYYY-MM-DD>","lever":"instructions","tag":"tests-not-run","ref":"weaver#<pr>"}' >> ~/dev/weaver/field-notes/reviews/fixes.jsonl
```

`patterns` then shows whether the tag still turns up in later reviews.

Rules: no secrets, no held-out eval samples, at most five-line excerpts. Reviews stay on this machine: `field-notes/` is git-ignored, weaver is public, and nothing from a private repository goes into a commit.
