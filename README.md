# weaver

weaver is a versioned [Pi](https://pi.dev) configuration: DeepSeek V4.1 Flash does the work and a stronger model steps in when it is needed (strategy A) — GLM 5.3 by default, Kimi K3.1 Pro with `/strong kimi` — all through one OpenRouter key with zero-data-retention routing. It adds a safety gate with per-repository protection rules, a quality gate with bounded self-repair, an escalation router, git checkpoints with `/rewind`, four subagent roles with a cross-model review chain, headless runs in Docker, a knowledge base over David's notes (QMD on his Mac, read-only, also reached from container runs), and a session report plus Claude Code skills for supervised dogfooding. Host and container load the same files.

The plan this implements is "Pi V1 – Konfigurationsplan" (28.10.2026) with the update "GLM 5.3 & DeepSeek über OpenRouter" (30.10.2026), strategy A from the planning chat (07.11.2026), the optional Kimi K3.1 Pro stand-in (08.11.2026) and the setup hardening of 10.11.2026. In that plan this repo is called `pi-config`.

- **Start here, from zero:** [docs/SETUP.md](docs/SETUP.md)
- **Acceptance tests, milestones, dogfooding:** [docs/RUNBOOK.md](docs/RUNBOOK.md)
- **How to work with weaver, DOs and DON'Ts:** [docs/HOW-TO-USE.md](docs/HOW-TO-USE.md)
- **Deviations from the plan and findings:** [docs/v1-notes.md](docs/v1-notes.md)
- **Renamed from pecker-nest on 29.11.2026, what to change on the Mac:** [docs/renaming.md](docs/renaming.md)

## Layout

```text
weaver/                  must live at ~/dev/weaver
├── package.json              Pi package: extensions, skills, prompts; pi-subagents agent dir
├── AGENTS.md                 rules for every agent working on this repo; CLAUDE.md only points here
├── extensions/
│   ├── safety-gate.ts        blocks rm -rf, git push/reset --hard/clean -f, gh merge/review/comment, curl|sh,
│   │                         writes to .env*/keys/.pi/ and the harness itself (this repo, Pi's and
│   │                         Claude Code's config dirs, ~/.agents); applies .pi/protect.json;
│   │                         /plan writes only PLAN.md
│   ├── quality-gate.ts       runs .pi/gate.json after code changes, ≤ 2 repair rounds, /gate command;
│   │                         also red when the diff weakens the checks: deleted or skipped tests,
│   │                         fewer test cases, suppressions, changed lint/type/test configuration
│   ├── router.ts             virtual model router/escalate: Flash (high) by default, the strong model
│   │                         (always max) for /plan, a red gate at repair round 2, loops, or /hard
│   │                         (until /flash); /strong glm|kimi picks it
│   ├── checkpoint.ts         git checkpoint before every prompt; /rewind, /checkpoints
│   ├── provider-log.ts       records the upstream OpenRouter provider of every request in the session
│   │                         file (from the stream, no extra request), for the session report
│   ├── bird.ts               the woodpecker: an ASCII bird on a perch above the editor (lib/bird-perch.ts)
│   │                         and a text line in the footer; looks, pecks, drums, turns red on the strong
│   │                         model, keeps the gate result; its trunk is a meter of the context until
│   │                         auto-compaction, the bubbles add the run's cost; /bird on|off, /meter
│   ├── vendor/               todo and questionnaire tools, copied unchanged from Pi's examples
│   └── lib/                  pure logic, unit-tested; harness.ts, safety-rules.ts and gate-message.ts also
│       │                     serve the Cursor adapter
│       ├── bird-meter.ts     the meter: compaction point as Pi computes it, trunk gauge, notes, cost sum,
│       │                     /meter texts
│       └── role-run.ts       role runs of pi-run.sh: role files, models from enabledModels, thinking
│                             levels, base ref, Pi's arguments per role (the knowledge base for scout,
│                             planner and worker, no MCP for the reviewer), the read-only verdict
├── skills/                   testing-ts, testing-py, best-practices (knowledge base), grill-me (manual);
│                             weaver-supervise, weaver-handoff for the supervising agent, weaver-review for a
│                             review per pull request: Pi's package leaves them out ("!skills/weaver-*"),
│                             scripts/link.sh links them per tool
├── prompts/                  /plan, /implement <step>, /review, /kb-status (what QMD indexed next to the
│                             notes checkouts and the refresh job's last pull)
├── agent/                    linked into ~/.pi/agent by scripts/link.sh
│   ├── settings.json         models, tools, compaction, packages (pinned pi-subagents), subagent defaults
│   ├── models.json           OpenRouter provider routing: ZDR only, no data collection; Kimi K3.1 Pro
│   │                         gets reasoning_content on replayed assistant messages
│   ├── APPEND_SYSTEM.md      global working principles
│   ├── mcp.json              MCP servers: kb, the knowledge base (QMD's HTTP endpoint on localhost:8181,
│   │                         no authentication); query and status are declared directly, get and
│   │                         multi_get load through tool_search, metadata is hidden
│   ├── agents/               scout + worker (DeepSeek V4.1 Flash), planner + reviewer (GLM 5.3, max)
│   └── prompts/              review-chain and its four steps
├── claude/skills/            symlinks to skills/weaver-*, so links made before the move keep working;
│                             goes with the Claude Code exit (06.12.2026)
├── cursor/                   Cursor adapter: weaver's safety rules and quality gate as Cursor hooks
│   ├── hooks.json            user-level hooks, installed as ~/.cursor/hooks.json by link.sh --cursor
│   ├── hooks/                one thin entry script per hook event
│   ├── lib/                  Cursor payload -> extensions/lib/ -> Cursor answer; trust list, log, turn state
│   ├── agents/reviewer.md    read-only reviewer subagent (model: inherit)
│   ├── user-rule.md          the text for Cursor's User Rules
│   ├── node.sh               starts hook scripts with the Node recorded at link time
│   └── capture/              the capture hook of docs/research/cursor-hooks.md
├── field-notes/              local session notes and reviews/ (git-ignored except README and TEMPLATE)
├── templates/                AGENTS.*.md, gate.*.json; undertext/ (gate.json, protect.json)
├── docker/                   Dockerfile.pi, pi-run.sh (container key from the Keychain, refuses a stale
│                             image; --role scout|planner|worker|reviewer with --model and --thinking
│                             starts one role instead of the router), task.sh (setup, model list, Pi,
│                             the gate after writers, the read-only check after scout, planner, reviewer)
├── scripts/
│   ├── link.sh               links agent/ into Pi's agent directory; --claude, --cursor, --pi also link the
│   │                         supervision skills into that tool's skills directory (weaver-review not for
│   │                         Pi); --cursor also installs
│   │                         the Cursor adapter; --cursor-capture / --cursor-capture-off install and
│   │                         remove Cursor's capture hook
│   ├── cursor-trust.sh       add | remove | list: the repositories where the gate may run in Cursor
│   ├── doctor.sh             is this machine ready? one PASS/WARN/FAIL line per check, with the fix;
│   │                         --docker adds the daemon and image checks for headless runs, --cursor the
│   │                         Cursor adapter; the knowledge base and its sources only ever warn
│   ├── kb-sources.sh         per collection of QMD's index: branch, the remote's default branch
│   │                         (git ls-remote), uncommitted notes, open pull requests, the refresh job's
│   │                         last pull; --json for doctor.sh and /kb-status; reads only the collections'
│   │                         paths from QMD's index file and refresh.json, never runs qmd
│   ├── build-image.sh        builds the Docker image, labelled with the commit it contains
│   ├── role-args.ts          role runs for pi-run.sh and task.sh: checks the call, prints Pi's arguments
│   │                         NUL-separated, snapshots and compares the repository for read-only roles
│   ├── probe-openrouter.ts   live probe of the three models (a few cents, run by hand): endpoints under
│   │                         the routing block, tool loop, cross-model replay, GLM preserved thinking
│   ├── field-note.ts         for the supervision skills: the configuration under test (commit, Pi,
│   │                         thinking level per tier and role, strong model) and the open field note
│   ├── session-report.ts     cost, models, switches per reason and strong model and what became of
│   │                         them, request-time fallbacks, errors per upstream provider, failed
│   │                         edits, loops, gates from Pi's session logs or a pi-run.sh run's JSON
│   │                         stream (offline; role runs with the caller's model and exit codes)
│   ├── weaver-review.ts        for weaver-review: collect (the pull request, its window, the Pi sessions or,
│   │                         with --from role-runs, the role runs in it, the Cursor adapter's records,
│   │                         CI, the configuration under test) and patterns (problem tags per lever
│   │                         across the saved reviews, per origin with --from)
│   └── container-config.ts   image build: kb reaches QMD on the host through host.docker.internal; every
│                             other host-only MCP server and its subagent tools off
└── test/                     unit tests; e2e/ runs real Pi against a scripted OpenRouter mock and a QMD mock
```

## Quick start

```bash
git clone -b main https://github.com/davidkutt/weaver-coding-agent ~/dev/weaver
~/dev/weaver/scripts/link.sh --claude
pi            # first start installs pi-subagents@0.87.0; then /login openrouter
pi list       # ~/dev/weaver and npm:pi-subagents@0.87.0
~/dev/weaver/scripts/doctor.sh   # tools, links, login, models; --docker adds daemon and image
```

In a session: `/plan <task>`, `/implement <step>`, `/review`, `/hard` and `/flash`, `/strong glm|kimi`, `/rewind`, `/gate`, `/skill:grill-me <idea>`, `/kb-status`. After a session: `node ~/dev/weaver/scripts/session-report.ts --cwd <repo>`; after a headless run: `node ~/dev/weaver/scripts/session-report.ts ~/dev/weaver/runs/<run_id>.jsonl`.

## Supervision and review skills in Claude Code, Cursor and Pi

`weaver-supervise` and `weaver-handoff` (one session, for the planning chat) and `weaver-review` (one pull request, for the setup around the agent) live in `skills/` (field-notes/README.md). `scripts/link.sh` links them into each tool you name, combinable and safe to repeat; Pi gets no `weaver-review`, because there weaver's own models would grade weaver's work. It never moves or replaces anything in a skills directory that is not its own link; that shows as `foreign` and exit code 1.

| Flag | Target | Command in the tool |
| --- | --- | --- |
| `--claude` | `${CLAUDE_CONFIG_DIR:-~/.claude}/skills/` | `/weaver-supervise`, `/weaver-handoff`, `/weaver-review` |
| `--cursor` | `~/.cursor/skills/` | `/weaver-supervise`, `/weaver-handoff`, `/weaver-review` |
| `--pi` | `${PI_CODING_AGENT_DIR:-~/.pi/agent}/skills/` | `/skill:weaver-supervise`, `/skill:weaver-handoff` |

bash:

```bash
~/dev/weaver/scripts/link.sh --cursor --pi           # add --claude until the Claude Code exit
~/dev/weaver/scripts/link.sh --check --cursor --pi   # change nothing, report
for d in ~/.cursor/skills/weaver-* ~/.pi/agent/skills/weaver-*; do echo "$d -> $(readlink "$d")"; done
```

fish:

```fish
~/dev/weaver/scripts/link.sh --cursor --pi           # add --claude until the Claude Code exit
~/dev/weaver/scripts/link.sh --check --cursor --pi   # change nothing, report
for d in ~/.cursor/skills/weaver-* ~/.pi/agent/skills/weaver-*; echo "$d -> "(readlink $d); end
```

Cursor also loads `~/.claude/skills/`, so with `--claude` and `--cursor` both, Cursor sees the skills twice until the Claude links are gone. `--cursor` also installs the Cursor adapter (hooks, reviewer subagent, three skills in `~/.agents/skills/`); see [docs/SETUP.md](docs/SETUP.md), section 8. In Pi, weaver's own safety gate refuses writes under `~/dev/weaver`, the field notes included; the skills then hand David the note's text instead.

## Checks

```bash
npm ci
npm run check        # typecheck + unit tests
npm run e2e          # real Pi + scripted OpenRouter mock: models, routing, gates, protection, /plan, trust,
                     # router, subagents, review chain, session report
scripts/build-image.sh   # weaver-pi, labelled with the commit; pi-run.sh refuses a stale image
npm run e2e:docker       # headless run in the container (acceptance tests 10, 11), one role run per role
```

The end-to-end tests cost no tokens: a local mock speaks OpenRouter's streaming chat-completions API and scripts the model's tool calls, so they check the wiring, not the models' judgment. What the real models and OpenRouter do with these requests is the job of `node scripts/probe-openrouter.ts`: it sends about twenty small real requests through Pi's own client and writes a report to `runs/`.
