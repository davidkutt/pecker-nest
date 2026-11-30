# Findings: the knowledge base on QMD, also for container runs

Part 1 of [`docs/tasks/qmd-kb.md`](../tasks/qmd-kb.md), read and tested on 30 November 2026. No real QMD ran: the
probes ran Pi against `test/e2e/mock-qmd.ts`, which imitates what QMD's source shows. Nothing blocks Part 2.

## Short answer

Pi 1.5.0 connects to an unauthenticated, stateless Streamable HTTP server without any configuration beyond the
URL and sends no `Origin` header, so QMD's origin screen lets it through. In a role run, MCP tools are named in
`--tools` as `mcp__kb__query`, not `mcp:kb/query` (that is pi-subagents' syntax). Three details shape Part 2:

- **`get` needs `tool_search` in a role run.** Naming a tool in `--tools` declares it only if its exposure is
  `direct`. `get` is `deferred` in `agent/mcp.json`, so the role run also lists `tool_search`, which then can
  load only the tools the list names.
- **A role run without the knowledge base needs `--no-mcp`.** Without an `mcp__` entry, `--tools` keeps MCP
  tools registered for codemode and `tool_search`. None of them is declared, but Pi still connects and its
  system prompt lists `kb`. `--no-mcp` stops both.
- **An unreachable `kb` does not fail a role run.** The run goes on without the tools, exit code 0, and says
  nothing about it on stderr or in the JSON stream. `task.sh` needs no health check.

No QMD command lists the collections with their paths as JSON. The MCP `status` tool does, but only while the
service runs, and every `qmd` command that opens the index takes a write lock on it. `kb-sources.sh` therefore
reads the paths from the index's YAML file, as QMD does itself.

## Sources

| Short name | What | Version |
| --- | --- | --- |
| `pi/` | `node_modules/@earendil-works/pi-coding-agent` after `npm ci` | 1.5.0, the version pinned in `package.json` |
| `pi-mcp/` | `node_modules/@earendil-works/pi-mcp` (Pi's MCP client) | 1.5.0 |
| `qmd/` | npm tarball `@tobilu/qmd`, read from `npm pack` in a temporary directory, not installed | 2.9.0 |
| `mcp-server/` | npm tarball `@modelcontextprotocol/server`, QMD's MCP server SDK (`qmd/package.json`), read the same way | 2.4.0 |
| probe | Pi 1.5.0 against `test/e2e/mock-qmd.ts` and the OpenRouter mock of the e2e tests: `pi mcp list`, and `pi --mode json` runs with the arguments of a role run. No paid call. The scenarios that matter are part of `npm run e2e`. | 30 November 2026 |

## Questions

| Id | Answer | Status | Source |
| --- | --- | --- | --- |
| Q1 | **Yes.** An HTTP server without an `Authorization` header is an OAuth server for Pi, but the OAuth provider only acts after a 401; QMD never sends one, so Pi just connects. Pi sends `initialize` with protocol version `2025-11-25`, then `notifications/initialized`, then opens a `GET` stream and accepts a 405 for it as "no stream". QMD 2.9.0 serves 2025-era clients through the SDK's stateless fallback, JSON responses, and answers `GET` and `DELETE` with 405. The probe: `pi mcp list` printed `kb: connected, 5 tools (deferred, global)`, `tools: query [direct], get, multi_get, status [direct], metadata [hidden]`. | documented, from source, tested against a mock | `pi/docs/mcp.md:64,133`; `pi/dist/extensions/mcp/runtime.js:35-41,51-58`; `pi-mcp/dist/client.js:128-144`; `pi-mcp/dist/protocol/types.js:1,6`; `pi-mcp/dist/transports/streamable-http.js:169,401-411`; `qmd/dist/mcp/server.js:1364-1366`; `mcp-server/dist/createMcpHandler-DzlXH0KL.d.mts:258-264`; probe |
| Q1 | **No `Origin` header.** Pi's headers are the configured ones plus `Mcp-Session-Id`, `MCP-Protocol-Version` and `Authorization` when it has a token; Node's `fetch` adds no `Origin`. The probe's mock recorded `origin: null` on all four requests and `Host: 127.0.0.1:<port>`. QMD rejects a non-loopback `Origin` and a `Host` that is neither loopback nor listed in `QMD_ALLOWED_HOSTS`; it matches the list against the whole header and its hostname, so `host.docker.internal` covers `host.docker.internal:8181`. | from source, tested against a mock | `pi-mcp/dist/transports/streamable-http.js:254-264`; `qmd/dist/mcp/origin-guard.js:80-136`; `qmd/README.md:165-185`; probe |
| Q2 | **Yes, named `mcp__kb__query`.** Tools are registered as `mcp__<server>__<tool>`. Once a `--tools` entry starts with `mcp__`, the list filters MCP tools too, so `--tools read,…,mcp__kb__query,mcp__kb__get` keeps only those two of `kb`. A named tool is declared only when its exposure is `direct`: the probe declared `mcp__kb__query` but not `mcp__kb__get` (`deferred`). With `tool_search` added, the model loaded `mcp__kb__get` with one search, and the search offered no other tool. Without any `mcp__` entry, MCP tools stay registered for codemode and `tool_search` but are not declared; Pi still connects, and its system prompt lists `kb` under `mcp_servers`. `--no-mcp` stops the connection and the listing. | documented, from source, tested against a mock | `pi/docs/mcp.md:77,230`; `pi/docs/cli.md:120,132,138,198-199`; `pi/dist/core/agent-session.js:1151-1167,2948-2976`; probe |
| Q3 | **It runs without the tools, exit code 0, silently.** The connection fails after the retries (250 ms, 1 s); the first prompt waits for it only because `query` is `direct`. The probe's role run with `kb` down took about 1.1 s longer, declared `read, grep, find, ls, bash` (and `tool_search` when listed), wrote nothing to stderr and no notice to the JSON event stream, and ended with exit code 0. `npm run e2e` runs a scout role run with `kb` down and checks the same. | documented, tested against a mock | `pi/docs/mcp.md:96-100`; `pi/dist/extensions/mcp/runtime.js:20`; probe; `test/e2e/run.ts` (scenario "knowledge base is registered but its server is not running") |
| Q4 | **No CLI command lists the paths as JSON.** `qmd --index granary collection list` prints names, glob, file count and update time, but no path and has no `--json`. `collection show <name>` prints `Path:` as text, one collection at a time. `qmd status` prints no paths. The MCP `status` tool returns every collection with `path` in `structuredContent`, but only while the service runs. Every `qmd` command that opens the index first syncs `index.yml` into the SQLite index inside an `IMMEDIATE` transaction (a write lock, and a write when the YAML changed since the last sync). The collections live in `<config dir>/<index>.yml`: `QMD_CONFIG_DIR`, else `$XDG_CONFIG_HOME/qmd`, else `~/.config/qmd`; `collections.<name>.path` is the absolute folder. `kb-sources.sh` reads that file and starts no `qmd` process. | documented, from source | `qmd/dist/cli/qmd.js:38-69,1587-1620,4413-4438,361-470`; `qmd/dist/store.js:1362-1400`; `qmd/dist/collections.js:27-61`; `qmd/README.md:761,774,849-915`; `qmd/dist/mcp/server.js:537-566` |
| Q5 | **Per collection: `name`, `path`, `pattern`, `documents` and `lastUpdated`**, plus the top metadata keys. `lastUpdated` is the newest file modification time among the collection's indexed notes, not the time of the last index run. Pending embeddings (`needsEmbedding`), `hasVectorIndex`, `pendingMetadata` and `totalDocuments` are given for the whole index only, not per collection. A collection without indexed documents is missing from the list. The text part repeats name, path and document count. | from source | `qmd/dist/mcp/server.js:537-566`; `qmd/dist/store.js:5326-5378,1852,1859`; `qmd/dist/store.d.ts:623-651` |

## Consequences for Part 2

- **Role runs:** scout, planner and worker get `mcp__kb__query`, `mcp__kb__get` and `tool_search`; the reviewer
  gets `--no-mcp`. Interactive subagents keep their tool lists (P5 in
  [`granary-kb-auth.md`](granary-kb-auth.md) still holds for pi-subagents).
- **No health check in `task.sh`:** Q3 shows the run carries on. Whether a run used the knowledge base shows in
  its JSONL as `mcp__kb__query` calls.
- **e2e:** QMD on David's Mac listens on 8181, so the e2e tests point `kb` at a closed port for the "not
  running" state and at the mock for the scenario that queries it.
- **`kb-sources.sh`:** folders from `<config dir>/${QMD_INDEX:-granary}.yml`, the refresh job's state from
  `refresh.json`. No `qmd` call, so the script stays read-only for QMD's index as well.
- **`/kb-status`:** QMD's side has no per-collection pending embeddings and no time of the last index run; the
  refresh job's `refresh.json` gives the time of the last pull and its result per collection.

## Open checks

Only on the Mac, with the real service (hand checks in the brief):

1. Pi against the real QMD 2.9.x (`doctor.sh`, test 6). The probe used a mock built from QMD's source.
2. Test 14: whether Docker Desktop forwards `host.docker.internal:8181` to a service bound to the host's
   loopback only.
