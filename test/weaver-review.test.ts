import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";
import {
	assess,
	commitsDuring,
	countPatterns,
	cursorActivity,
	type CursorLogEntry,
	emptyActivity,
	type Facts,
	findRoleRuns,
	isRepo,
	LEVERS,
	namesRepo,
	overlaps,
	parseCursorLog,
	parsePrRef,
	parseRecords,
	piSessions,
	type PullRequest,
	pullRequestFromGh,
	renderCollect,
	renderPatterns,
	reviewWindow,
	type RoleRunLog,
	summarizeChecks,
	TAGS,
	toRecord,
	type Window,
} from "../scripts/weaver-review.ts";
import { encodeCwd } from "../scripts/session-report.ts";

const WEAVER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(WEAVER, "scripts/weaver-review.ts");
const HOME = "/Users/david";
const REPO = "/Users/david/dev/undertext";

const dirs: string[] = [];
after(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

/** `gh pr view --json …` as gh prints it, commits deliberately out of order. */
const ghJson = {
	number: 12,
	url: "https://github.com/davidkutt/undertext/pull/12",
	state: "OPEN",
	headRefName: "feat/m1-parser",
	headRefOid: "c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3",
	baseRefName: "main",
	commits: [
		{ oid: "b2", committedDate: "2026-11-20T11:00:00Z", authoredDate: "2026-11-20T11:00:00Z", messageHeadline: "feat: parser" },
		{ oid: "a1", committedDate: "2026-11-20T10:00:00Z", authoredDate: "2026-11-20T10:00:00Z", messageHeadline: "test: parser" },
	],
	files: [
		{ path: "src/parser.ts", additions: 120, deletions: 4 },
		{ path: "test/parser.test.ts", additions: 60, deletions: 0 },
	],
	statusCheckRollup: [
		{ __typename: "CheckRun", name: "check", status: "COMPLETED", conclusion: "SUCCESS" },
		{ __typename: "StatusContext", context: "ci/lint", state: "SUCCESS" },
	],
};
const pr: PullRequest = pullRequestFromGh(ghJson);
const window: Window = { start: "2026-11-20T08:00:00.000Z", end: "2026-11-20T11:00:00Z", source: "branch-point" };

function facts(overrides: Partial<Facts> = {}): Facts {
	return {
		origin: "weaver",
		pr,
		window,
		piSessions: [{ file: "/s/a.jsonl", start: "2026-11-20T09:00:00Z", end: "2026-11-20T11:30:00Z", commits: 2, edits: 14 }],
		cursor: emptyActivity(),
		local: { head: pr.headRefOid, matchesPr: true, dirty: false, gateConfig: `${REPO}/.pi/gate.json`, canRunCheck: true },
		weaver: { config: "weaver e0c4cfd, Pi 1.5.0", commit: "e0c4cfd", dirty: false, changedSinceWindowStart: false },
		...overrides,
	};
}

describe("pull request", () => {
	it("reads a number, #number or a pull request URL", () => {
		assert.equal(parsePrRef("12"), 12);
		assert.equal(parsePrRef("#12"), 12);
		assert.equal(parsePrRef("https://github.com/davidkutt/undertext/pull/12"), 12);
		assert.equal(parsePrRef("https://github.com/davidkutt/undertext/pull/12/files"), 12);
		assert.equal(parsePrRef("feat/m1"), undefined);
	});

	it("keeps the fields it needs and sorts commits oldest first", () => {
		assert.deepEqual(
			pr.commits.map((commit) => commit.oid),
			["a1", "b2"],
		);
		assert.equal(pr.number, 12);
		assert.equal(pr.headRefName, "feat/m1-parser");
		assert.equal(pr.files.length, 2);
		assert.equal(pr.checks.state, "green");
		assert.equal(JSON.stringify(pr).includes("messageHeadline"), false, "commit messages are not kept");
	});

	it("sums up check runs and status contexts", () => {
		assert.equal(summarizeChecks([]).state, "none");
		assert.equal(summarizeChecks(undefined).state, "none");
		assert.deepEqual(summarizeChecks([{ status: "IN_PROGRESS", conclusion: "" }, { status: "COMPLETED", conclusion: "SUCCESS" }]), {
			state: "pending",
			total: 2,
			success: 1,
			failure: 0,
			pending: 1,
		});
		assert.equal(summarizeChecks([{ state: "PENDING" }]).state, "pending");
		assert.equal(summarizeChecks([{ status: "COMPLETED", conclusion: "FAILURE" }, { status: "IN_PROGRESS" }]).state, "red", "a failure wins over a running check");
		assert.equal(summarizeChecks([{ state: "ERROR" }]).state, "red");
		assert.equal(summarizeChecks([{ status: "COMPLETED", conclusion: "SKIPPED" }, { status: "COMPLETED", conclusion: "NEUTRAL" }]).state, "green");
	});

	it("proposes the window from the branch point, --since or the first commit", () => {
		assert.deepEqual(reviewWindow(pr, "2026-11-19T17:00:00.000Z"), { start: "2026-11-19T17:00:00.000Z", end: "2026-11-20T11:00:00Z", source: "branch-point" });
		assert.deepEqual(reviewWindow(pr, "2026-11-19T17:00:00.000Z", "2026-11-20T09:30:00Z"), { start: "2026-11-20T09:30:00.000Z", end: "2026-11-20T11:00:00Z", source: "since" });
		assert.deepEqual(reviewWindow(pr, undefined), { start: "2026-11-20T10:00:00Z", end: "2026-11-20T11:00:00Z", source: "first-commit" });
	});

	it("tells overlapping spans and commits during a span", () => {
		assert.equal(overlaps({ start: "2026-11-20T07:00:00Z", end: "2026-11-20T08:30:00Z" }, window), true);
		assert.equal(overlaps({ start: "2026-11-20T06:00:00Z", end: "2026-11-20T07:59:00Z" }, window), false);
		assert.equal(overlaps({ start: "2026-11-20T11:01:00Z", end: "2026-11-20T12:00:00Z" }, window), false);
		assert.equal(overlaps({ start: undefined, end: "2026-11-20T09:00:00Z" }, window), false);
		assert.equal(commitsDuring(pr, "2026-11-20T09:00:00Z", "2026-11-20T10:30:00Z"), 1);
		assert.equal(commitsDuring(pr, "2026-11-20T09:00:00Z", "2026-11-20T11:00:00Z"), 2);
		assert.equal(commitsDuring(pr, undefined, "2026-11-20T11:00:00Z"), 0);
	});
});

describe("Pi sessions", () => {
	function session(dir: string, name: string, stamps: string[], edits: number) {
		const entries: unknown[] = [{ type: "session", cwd: REPO, timestamp: stamps[0] }];
		for (let index = 0; index < edits; index++) {
			entries.push({ type: "message", timestamp: stamps[0], message: { role: "assistant", model: "m", content: [{ type: "toolCall", id: `e${name}${index}`, name: "edit", arguments: { path: `f${index}` } }] } });
		}
		entries.push({ type: "message", timestamp: stamps.at(-1), message: { role: "user", content: [{ type: "text", text: "x" }] } });
		const file = join(dir, name);
		writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join("\n"));
		const time = new Date(stamps.at(-1)!);
		utimesSync(file, time, time);
	}

	it("lists the sessions that overlap the window with their commits and edits", () => {
		const sessions = tempDir("weaver-review-sessions-");
		const dir = join(sessions, encodeCwd(REPO));
		mkdirSync(dir, { recursive: true });
		session(dir, "old.jsonl", ["2026-11-19T09:00:00Z", "2026-11-19T10:00:00Z"], 3);
		session(dir, "planning.jsonl", ["2026-11-20T08:10:00Z", "2026-11-20T08:50:00Z"], 0);
		session(dir, "build.jsonl", ["2026-11-20T09:00:00Z", "2026-11-20T11:30:00Z"], 4);
		const found = piSessions(REPO, window, pr, { PI_CODING_AGENT_SESSION_DIR: sessions });
		assert.deepEqual(
			found.map((item) => [item.file.split("/").at(-1), item.commits, item.edits]),
			[
				["planning.jsonl", 0, 0],
				["build.jsonl", 2, 4],
			],
		);
	});

	it("finds nothing for a repository Pi never ran in", () => {
		assert.deepEqual(piSessions("/nowhere", window, pr, { PI_CODING_AGENT_SESSION_DIR: tempDir("weaver-review-empty-") }), []);
	});
});

/**
 * The two files docker/pi-run.sh leaves for a run: `<run_id>.jsonl` (Pi's JSON event stream, docs/json.md)
 * and `<run_id>.stderr.log` (docker/task.sh's marker lines). `role` undefined makes a plain run.
 */
function writeRun(dir: string, runId: string, options: { role?: string; stamps: [string, string]; edits?: number; ended?: boolean; stream?: boolean; gateExit?: number; readOnlyExit?: number }) {
	mkdirSync(dir, { recursive: true });
	const [start, end] = options.stamps;
	const records: unknown[] = [
		{ type: "session", version: 3, id: `id-${runId}`, timestamp: start, cwd: "/workspace" },
		{ type: "agent_start" },
		{ type: "message_end", message: { role: "user", content: "the caller's task", timestamp: Date.parse(start) } },
	];
	for (let index = 0; index < (options.edits ?? 0); index++) {
		records.push({ type: "message_update", assistantMessageEvent: { type: "toolcall_start", contentIndex: 0, id: `c${index}`, toolName: "edit" } });
		records.push({ type: "message_end", message: { role: "assistant", model: "deepseek/deepseek-v4.1-flash-1017", content: [{ type: "toolCall", id: `c${index}`, name: "edit", arguments: { path: `f${index}` } }], timestamp: Date.parse(start) } });
		records.push({ type: "message_end", message: { role: "toolResult", toolCallId: `c${index}`, toolName: "edit", isError: false, content: [{ type: "text", text: "ok" }], timestamp: Date.parse(start) } });
	}
	records.push({ type: "message_end", message: { role: "assistant", model: "deepseek/deepseek-v4.1-flash-1017", content: [{ type: "text", text: "report" }], timestamp: Date.parse(end) } });
	if (options.ended !== false) records.push({ type: "agent_end", messages: [], willRetry: false }, { type: "agent_settled", aborted: false });
	const log = ["=== models: pi update --models", "=== models exit: 0"];
	if (options.role) log.push(`=== role: ${options.role} model: openrouter/deepseek/deepseek-v4.1-flash-1017 thinking: high`);
	if (options.gateExit !== undefined) log.push("=== gate: node check.js", "secret check output", `=== gate exit: ${options.gateExit}`);
	if (options.readOnlyExit !== undefined) log.push(`=== read-only exit: ${options.readOnlyExit}`);
	writeFileSync(join(dir, `${runId}.stderr.log`), `${log.join("\n")}\n`);
	if (options.stream === false) return;
	const file = join(dir, `${runId}.jsonl`);
	writeFileSync(file, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
	const time = new Date(end);
	utimesSync(file, time, time);
}

/** A caller's log folder with one job: role runs inside and outside the window, a plain run, a run without stream, one Pi did not finish. */
function callerLogs(): string {
	const root = tempDir("weaver-review-role-logs-");
	const job = join(root, "job-42");
	writeRun(join(root, "job-41"), "20261119-090000-workspace-worker", { role: "worker", stamps: ["2026-11-19T09:00:00Z", "2026-11-19T09:30:00Z"], edits: 2, gateExit: 0 });
	writeRun(job, "20261120-081000-workspace-scout", { role: "scout", stamps: ["2026-11-20T08:10:00Z", "2026-11-20T08:20:00Z"], readOnlyExit: 0 });
	writeRun(job, "20261120-083000-workspace", { stamps: ["2026-11-20T08:30:00Z", "2026-11-20T08:40:00Z"], edits: 1, gateExit: 0 });
	writeRun(job, "20261120-084000-workspace-planner", { role: "planner", stamps: ["2026-11-20T08:40:00Z", "2026-11-20T08:50:00Z"], stream: false });
	writeRun(join(job, "task-1"), "20261120-090000-workspace-worker", { role: "worker", stamps: ["2026-11-20T09:00:00Z", "2026-11-20T10:02:00Z"], edits: 3, gateExit: 0 });
	writeRun(join(job, "task-1"), "20261120-100500-workspace-reviewer", { role: "reviewer", stamps: ["2026-11-20T10:05:00Z", "2026-11-20T10:20:00Z"], ended: false, readOnlyExit: 0 });
	return root;
}

describe("role runs", () => {
	it("knows pi-run.sh's run id for a role run against a repository folder", () => {
		assert.equal(namesRepo("20261120-090000-undertext-worker", "undertext"), true);
		assert.equal(namesRepo("20261120-090000-under.text-scout", "under.text"), true);
		assert.equal(namesRepo("20261120-090000-underXtext-scout", "under.text"), false, "the folder name is literal");
		assert.equal(namesRepo("20261120-090000-undertext", "undertext"), false, "a plain run");
		assert.equal(namesRepo("20261120-090000-workspace-worker", "undertext"), false);
		assert.equal(namesRepo("20261120-090000-undertext-writer", "undertext"), false);
	});

	it("lists the caller's role runs in the window, recursively, with role, model, edits and exit codes", () => {
		const root = callerLogs();
		const { runs, search } = findRoleRuns([root], true, "undertext", window, pr);
		assert.deepEqual(
			runs.map((run) => [run.runId, run.role, run.edits, run.commits, run.gateExit, run.readOnlyExit, run.ended]),
			[
				["20261120-081000-workspace-scout", "scout", 0, 0, undefined, 0, true],
				["20261120-090000-workspace-worker", "worker", 3, 1, 0, undefined, true],
				["20261120-100500-workspace-reviewer", "reviewer", 0, 0, undefined, 0, false],
			],
		);
		const worker = runs[1];
		assert.equal(worker.stream, join(root, "job-42", "task-1", "20261120-090000-workspace-worker.jsonl"));
		assert.equal(worker.log, join(root, "job-42", "task-1", "20261120-090000-workspace-worker.stderr.log"));
		assert.equal(worker.model, "openrouter/deepseek/deepseek-v4.1-flash-1017");
		assert.equal(worker.thinking, "high");
		assert.deepEqual([worker.start, worker.end], ["2026-11-20T09:00:00Z", "2026-11-20T10:02:00.000Z"], "from the session header and the last message");
		assert.deepEqual(search.missing, []);
		assert.equal(search.plain, 1, "the run without === role:");
		assert.deepEqual(search.noStream, [join(root, "job-42", "20261120-084000-workspace-planner.stderr.log")]);
		assert.equal(search.otherRepo, 0, "--role-logs keeps every run id");
		assert.equal(JSON.stringify(runs).includes("secret check output") || JSON.stringify(runs).includes("the caller's task"), false, "no output or task text");
	});

	it("keeps only runs that name the repository's folder without --role-logs", () => {
		const root = callerLogs();
		writeRun(root, "20261120-093000-undertext-worker", { role: "worker", stamps: ["2026-11-20T09:30:00Z", "2026-11-20T09:40:00Z"], edits: 1, gateExit: 2 });
		const { runs, search } = findRoleRuns([root], false, "undertext", window, pr);
		assert.deepEqual(
			runs.map((run) => [run.runId, run.gateExit]),
			[["20261120-093000-undertext-worker", 2]],
		);
		assert.equal(search.otherRepo, 5);
		assert.deepEqual(search.noStream, [], "a run of another repository is not counted as missing its stream");
	});

	it("names a --role-logs folder that does not exist", () => {
		const missing = join(tempDir("weaver-review-role-logs-"), "nope");
		assert.deepEqual(findRoleRuns([missing], true, "undertext", window, pr).search.missing, [missing]);
		assert.deepEqual(findRoleRuns([missing], false, "undertext", window, pr).search.missing, [], "the default folder may be missing");
	});
});

describe("Cursor adapter log", () => {
	const at = (minute: number) => `2026-11-20T10:${String(minute).padStart(2, "0")}:00.000Z`;
	const log: CursorLogEntry[] = [
		{ time: at(1), event: "beforeSubmitPrompt", decision: "start", repo: REPO },
		{ time: at(2), event: "preToolUse", decision: "deny", rule: "env-file", tool: "Read", repo: REPO } as CursorLogEntry,
		{ time: at(3), event: "stop", decision: "repair", repo: REPO, gate: "red", round: 1, findings: 1 },
		{ time: at(4), event: "stop", decision: "green", repo: REPO, gate: "green", round: 1, findings: 0 },
		{ time: at(5), event: "stop", decision: "skip", rule: "docs-only", repo: REPO },
		{ time: at(6), event: "stop", decision: "skip", rule: "no-change", repo: REPO },
		{ time: at(7), event: "stop", decision: "final", rule: "rounds-used", repo: `${HOME}/.cursor/worktrees/undertext/fix-x`, gate: "red", round: 4, findings: 2 },
		{ time: at(8), event: "stop", decision: "green", repo: "/Users/david/dev/other", gate: "green" },
		{ time: "2026-11-21T10:00:00.000Z", event: "stop", decision: "green", repo: REPO, gate: "green" },
	];

	it("parses JSON lines and skips broken ones", () => {
		assert.equal(parseCursorLog(`${JSON.stringify(log[0])}\nnot json\n\n${JSON.stringify(log[1])}`).length, 2);
	});

	it("matches the checkout and Cursor worktrees of the same repository only", () => {
		assert.equal(isRepo(REPO, REPO, HOME), true);
		assert.equal(isRepo(`${HOME}/.cursor/worktrees/undertext/fix-x`, REPO, HOME), true);
		assert.equal(isRepo(`${HOME}/.cursor/worktrees/undertext-old/fix-x`, REPO, HOME), false);
		assert.equal(isRepo("/Users/david/dev/other", REPO, HOME), false);
		assert.equal(isRepo(undefined, REPO, HOME), false);
	});

	it("sums up gate runs, turns that changed files and blocks inside the window", () => {
		const activity = cursorActivity(log, REPO, window, HOME);
		assert.equal(activity.entries, 7);
		assert.deepEqual(activity.gate, { runs: 3, green: 1, red: 2, repairs: 1, handedBack: 1, findings: 3 });
		assert.deepEqual(activity.changedTurns, [at(4), at(5), at(7)], "a repair round continues its turn; no-change is not a change");
		assert.equal(activity.last, "red");
		assert.deepEqual(activity.blocks, { "env-file": 1 });
	});
});

describe("assess", () => {
	it("is ready when everything is there", () => {
		assert.deepEqual(assess(facts()), { aborts: [], warnings: [] });
	});

	it("stops without a pull request", () => {
		const verdict = assess(facts({ pr: undefined, prError: "gh pr view failed (exit 1)" }));
		assert.deepEqual(verdict.aborts, ["gh pr view failed (exit 1)"]);
	});

	it("stops a weaver review without a Pi session, and points to --from cursor when weaver was only the default", () => {
		const verdict = assess(facts({ piSessions: [], piDir: "/s/--undertext--" }));
		assert.match(verdict.aborts.join("\n"), /no Pi session.*\/s\/--undertext--/);
		assert.doesNotMatch(verdict.aborts.join("\n"), /--from cursor/);
		const defaulted = assess(facts({ originDefault: true, piSessions: [], piDir: "/s/--undertext--" }));
		assert.match(defaulted.aborts.join("\n"), /no Pi session.*--from was not given.*--from cursor/);
	});

	it("asks David about Cursor turns that changed files beside or outside weaver's sessions", () => {
		const cursor = { ...emptyActivity(), changedTurns: ["2026-11-20T10:00:00.000Z", "2026-11-20T08:30:00.000Z"] };
		const verdict = assess(facts({ cursor }));
		assert.deepEqual(verdict.aborts, []);
		assert.match(verdict.warnings.join("\n"), /outside weaver's sessions \(1 turn\(s\): 2026-11-20T08:30:00.000Z\)/);
		assert.match(verdict.warnings.join("\n"), /in 1 turn\(s\) while weaver's sessions ran/);
	});

	it("stops a Cursor review when a Pi session made commits of the PR, and asks about other Pi edits", () => {
		const verdict = assess(
			facts({
				origin: "cursor",
				piSessions: [
					{ file: "/s/build.jsonl", start: "2026-11-20T09:00:00Z", end: "2026-11-20T11:30:00Z", commits: 2, edits: 4 },
					{ file: "/s/other.jsonl", start: "2026-11-20T08:00:00Z", end: "2026-11-20T08:30:00Z", commits: 0, edits: 1 },
					{ file: "/s/read.jsonl", start: "2026-11-20T08:00:00Z", end: "2026-11-20T08:30:00Z", commits: 1, edits: 0 },
				],
			}),
		);
		assert.deepEqual(verdict.aborts, ["one PR, one model: 1 Pi session(s) changed files and made commits of this PR (build.jsonl)"]);
		assert.match(verdict.warnings.join("\n"), /other\.jsonl/);
		assert.match(verdict.warnings.join("\n"), /no Cursor adapter gate record/);
	});

	it("takes a Cursor PR's gate from the adapter, so CI may still run", () => {
		const cursor = { ...emptyActivity(), gate: { runs: 2, green: 1, red: 1, repairs: 1, handedBack: 0, findings: 0 }, last: "green" as const };
		const running = { ...pr, checks: summarizeChecks([{ status: "IN_PROGRESS" }]) };
		const verdict = assess(facts({ origin: "cursor", piSessions: [], cursor, pr: running, local: { matchesPr: false, dirty: false, canRunCheck: false } }));
		assert.deepEqual(verdict, { aborts: [], warnings: [] });
	});

	it("needs CI or a local check for the final gate state", () => {
		const running = { ...pr, checks: summarizeChecks([{ status: "IN_PROGRESS" }]) };
		assert.match(assess(facts({ pr: running })).warnings.join("\n"), /CI is still running: run the check command/);
		const elsewhere = { head: "d4", matchesPr: false, dirty: false, gateConfig: `${REPO}/.pi/gate.json`, canRunCheck: false };
		assert.match(assess(facts({ pr: running, local: elsewhere })).aborts.join("\n"), /CI is still running and the check cannot be repeated locally \(HEAD is not the PR's head commit\)/);
		const none = { ...pr, checks: summarizeChecks([]) };
		assert.match(assess(facts({ pr: none, local: { ...elsewhere, gateConfig: undefined } })).aborts.join("\n"), /no CI checks and the check cannot be repeated locally \(no \.pi\/gate\.json\)/);
		const dirty = { ...elsewhere, matchesPr: true, dirty: true };
		assert.match(assess(facts({ pr: none, local: dirty })).aborts.join("\n"), /uncommitted changes/);
		const red = { ...pr, checks: summarizeChecks([{ status: "COMPLETED", conclusion: "FAILURE" }]) };
		assert.deepEqual(assess(facts({ pr: red, local: elsewhere })).aborts, [], "a red CI is a final state");
	});

	it("warns about a changed weaver, a large diff and sessions without commits", () => {
		const big = { ...pr, files: Array.from({ length: 41 }, (_, index) => ({ path: `f${index}`, additions: 1, deletions: 0 })) };
		const verdict = assess(
			facts({
				pr: big,
				weaver: { config: "c", commit: "e0c4cfd", dirty: true, changedSinceWindowStart: true },
				piSessions: [{ file: "/s/plan.jsonl", start: "2026-11-20T08:10:00Z", end: "2026-11-20T08:50:00Z", commits: 0, edits: 0 }, ...facts().piSessions],
			}),
		);
		assert.deepEqual(verdict.aborts, []);
		assert.equal(verdict.warnings.length, 4);
		assert.match(verdict.warnings.join("\n"), /large diff \(41 files, 41 lines\)/);
		assert.match(verdict.warnings.join("\n"), /1 Pi session\(s\) in the window made none of the PR's commits/);
	});
});

describe("assess role runs", () => {
	const run = (overrides: Partial<RoleRunLog> = {}): RoleRunLog => ({
		stream: "/logs/job/20261120-090000-workspace-worker.jsonl",
		log: "/logs/job/20261120-090000-workspace-worker.stderr.log",
		runId: "20261120-090000-workspace-worker",
		role: "worker",
		model: "openrouter/deepseek/deepseek-v4.1-flash-1017",
		thinking: "high",
		start: "2026-11-20T09:00:00Z",
		end: "2026-11-20T09:55:00Z",
		commits: 0,
		edits: 3,
		gateExit: 0,
		ended: true,
		...overrides,
	});
	const search = { dirs: ["/logs/job"], given: true, missing: [], plain: 0, noStream: [], otherRepo: 0 };
	const roleFacts = (overrides: Partial<Facts> = {}) => facts({ origin: "role-runs", piSessions: [], roleRuns: [run()], roleLogs: search, ...overrides });

	it("is ready with the caller's role runs and no host session, and asks nothing about them", () => {
		assert.deepEqual(assess(roleFacts()), { aborts: [], warnings: [] });
	});

	it("stops when no role run overlaps the window, or a --role-logs folder is missing", () => {
		assert.match(assess(roleFacts({ roleRuns: [] })).aborts.join("\n"), /no role run in \/logs\/job overlaps the window/);
		const missing = assess(roleFacts({ roleLogs: { ...search, missing: ["/logs/typo"] } }));
		assert.deepEqual(missing.aborts, ["role-log folder not found: /logs/typo"]);
		const byName = assess(roleFacts({ roleRuns: [], roleLogs: { ...search, dirs: ["/weaver/runs"], given: false, otherRepo: 3 } }));
		assert.match(byName.aborts.join("\n"), /only runs whose id names this repository's folder count \(3 other run\(s\) left out\): give the caller's log folder with --role-logs/);
	});

	it("warns about runs without stream, runs Pi did not finish, and another agent's changes", () => {
		const cursor = { ...emptyActivity(), changedTurns: ["2026-11-20T10:00:00.000Z"] };
		const verdict = assess(
			roleFacts({
				roleRuns: [run(), run({ runId: "20261120-100500-workspace-reviewer", role: "reviewer", edits: 0, ended: false })],
				roleLogs: { ...search, noStream: ["/logs/job/20261120-084000-workspace-planner.stderr.log"] },
				piSessions: [{ file: "/s/mine.jsonl", start: "2026-11-20T09:00:00Z", end: "2026-11-20T09:10:00Z", commits: 0, edits: 2 }],
				cursor,
			}),
		);
		assert.deepEqual(verdict.aborts, []);
		const text = verdict.warnings.join("\n");
		assert.match(text, /1 role run\(s\) have a stderr log but no stream, left out \(20261120-084000-workspace-planner\.stderr\.log\)/);
		assert.match(text, /1 role run\(s\) end without agent_end \(20261120-100500-workspace-reviewer\): Pi was stopped or crashed/);
		assert.match(text, /1 Pi session\(s\) on this machine changed files .*mine\.jsonl/);
		assert.match(text, /Cursor's agent changed files in this repository in the window \(1 turn\(s\)\)/);
		assert.doesNotMatch(text, /David confirms whether they belong/, "role runs are confirmed by the caller");
	});

	it("keeps the final gate state from CI or a local check", () => {
		const running = { ...pr, checks: summarizeChecks([{ status: "IN_PROGRESS" }]) };
		const elsewhere = { head: "d4", matchesPr: false, dirty: false, gateConfig: `${REPO}/.pi/gate.json`, canRunCheck: false };
		assert.match(assess(roleFacts({ pr: running, local: elsewhere })).aborts.join("\n"), /CI is still running and the check cannot be repeated locally/);
	});

	it("lists the role runs in their own table and points the session report at their streams", () => {
		const f = roleFacts({ roleRuns: [run(), run({ stream: "/logs/job/r.jsonl", role: "reviewer", edits: 0, gateExit: undefined, readOnlyExit: 4, commits: 1, ended: false })] });
		const text = renderCollect(f, assess(f));
		assert.match(text, /^- Origin: role-runs$/m);
		assert.match(text, /^- Role-log folders: `\/logs\/job` \(from --role-logs\)$/m);
		assert.match(text, /## Role runs in the window/);
		assert.match(text, /\| `\/logs\/job\/20261120-090000-workspace-worker\.jsonl` \| worker \| openrouter\/deepseek\/deepseek-v4\.1-flash-1017 \| high \| 2026-11-20T09:00:00Z → 2026-11-20T09:55:00Z \| 0 \| 3 \| 0 \| – \| yes \|/);
		assert.match(text, /\| `\/logs\/job\/r\.jsonl` \| reviewer \| .* \| 1 \| 0 \| – \| 4 \| no \|/);
		assert.match(text, /Session report: `node .*scripts\/session-report\.ts \/logs\/job\/20261120-090000-workspace-worker\.jsonl \/logs\/job\/r\.jsonl`/);
		assert.match(text, /Ready to review: the role runs come from the caller \(--role-logs\)\./);
		assert.doesNotMatch(text, /once David confirms the sessions/);
	});
});

describe("collect output", () => {
	it("holds counts, dates and paths, not titles or commit messages", () => {
		const text = renderCollect(facts(), assess(facts()));
		assert.match(text, /#12 \(open\)/);
		assert.match(text, /^- Origin: weaver$/m);
		assert.match(text, /2 commit\(s\), 2 file\(s\), \+180 −4/);
		assert.match(text, /\| `\/s\/a\.jsonl` \| .* \| 2 \| 14 \|/);
		assert.match(text, /scripts\/session-report\.ts \/s\/a\.jsonl/);
		assert.match(text, /Ready to review once David confirms the sessions/);
		assert.equal(text.includes("feat: parser"), false);
	});

	it("leaves out the gate section without a pull request", () => {
		const text = renderCollect(facts({ pr: undefined, prError: "no pull request found" }), assess(facts({ pr: undefined, prError: "no pull request found" })));
		assert.equal(text.includes("Final gate state"), false);
		assert.match(text, /Cannot review:\n- no pull request found/);
	});
});

describe("saved reviews", () => {
	const review = (date: string, pr: number, findings: [string, string][], observe: string[] = []) =>
		JSON.stringify({ kind: "review", date, repo: "undertext", pr, from: "weaver", weaverCommit: "e0c4cfd", reviewer: "Claude", taskMet: "partly", findings: findings.map(([lever, tag]) => ({ lever, tag })), observe: observe.map((tag) => ({ tag })) });

	it("has six levers and tags in kebab case", () => {
		assert.equal(LEVERS.length, 6);
		for (const tag of Object.keys(TAGS)) assert.match(tag, /^[a-z]+(-[a-z]+)*$/);
	});

	it("reads weaver-review blocks in Markdown and lines in .jsonl", () => {
		const markdown = ["# Review", "", "```json", "{\"kind\":\"review\"}", "```", "", "```weaver-review", review("2026-11-20", 12, [["instructions", "tests-not-run"]]), "```"].join("\n");
		const fromMarkdown = parseRecords(markdown, "/r/2026-11-20-undertext-pr12.md");
		assert.equal(fromMarkdown.records.length, 1, "only weaver-review blocks count");
		assert.deepEqual(fromMarkdown.errors, []);
		const lines = `${review("2026-11-21", 13, [])}\n\n${JSON.stringify({ kind: "fix", date: "2026-11-22", lever: "instructions", tag: "tests-not-run", ref: "weaver#15" })}\n`;
		const fromJsonl = parseRecords(lines, "/r/fixes.jsonl");
		assert.deepEqual(
			fromJsonl.records.map((record) => record.kind),
			["review", "fix"],
		);
	});

	it("names a broken record by file and line, never by its content", () => {
		const text = ["```weaver-review", "{broken", JSON.stringify({ kind: "review", date: "2026-11-20", repo: "secret-repo", pr: 1, from: "weaver", findings: [{ lever: "vibes", tag: "x" }] }), "```"].join("\n");
		const { records, errors } = parseRecords(text, "/r/a.md");
		assert.equal(records.length, 0);
		assert.deepEqual(errors, ["a.md:2: not valid JSON", "a.md:3: finding with an unknown lever"]);
		assert.match(String(toRecord({ kind: "review", date: "20.11.2026" }, "x")), /without a date/);
		assert.match(String(toRecord({ kind: "fix", date: "2026-11-20", lever: "task" }, "x")), /fix without a tag/);
		assert.match(String(toRecord({ kind: "note" }, "x")), /neither review nor fix/);
		assert.match(String(toRecord({ kind: "review", date: "2026-11-20", repo: "u", pr: 1, from: "pi", findings: [] }, "x")), /from is neither/);
	});

	it("reads a review of role runs and counts the origins apart", () => {
		const roleReview = JSON.stringify({ kind: "review", date: "2026-11-25", repo: "undertext", pr: 16, from: "role-runs", findings: [{ lever: "config", tag: "late-escalation" }, { lever: "instructions", tag: "tests-not-run" }], observe: [] });
		const parsed = parseRecords([review("2026-11-24", 15, [["instructions", "tests-not-run"]]), roleReview, JSON.stringify({ kind: "fix", date: "2026-11-20", lever: "instructions", tag: "tests-not-run" })].join("\n"), "/r/all.jsonl");
		assert.deepEqual(parsed.errors, []);
		assert.equal((parsed.records[1] as { from: string }).from, "role-runs");
		const all = countPatterns(parsed.records);
		assert.equal(all.reviews, 2);
		assert.deepEqual(all.origins, { weaver: 1, "role-runs": 1 });
		assert.equal(all.rows.find((row) => row.tag === "tests-not-run")?.reviews, 2);
		assert.match(renderPatterns(all, []), /Reviews counted: 2 \(weaver 1, role-runs 1\)\./);
		const roleOnly = countPatterns(parsed.records, undefined, "role-runs");
		assert.equal(roleOnly.reviews, 1);
		assert.equal(roleOnly.from, "role-runs");
		assert.deepEqual(roleOnly.rows.map((row) => row.tag).sort(), ["late-escalation", "tests-not-run"]);
		assert.deepEqual(roleOnly.rows.find((row) => row.tag === "tests-not-run")?.fix, { date: "2026-11-20", ref: undefined, reviewsAfter: 1, seenAfter: 1 }, "fixes apply to every origin");
		assert.match(renderPatterns(roleOnly, []), /Reviews counted: 1 \(role-runs only\)\./);
		assert.equal(countPatterns(parsed.records, undefined, "weaver").reviews, 1);
	});

	it("counts lever and tag pairs, recurring ones and what a fix changed", () => {
		const parsed = parseRecords(
			[
				review("2026-11-18", 10, [["instructions", "tests-not-run"], ["instructions", "tests-not-run"], ["task", "scope-creep"]], ["edit-loop"]),
				review("2026-11-19", 11, [["instructions", "tests-not-run"]], ["edit-loop"]),
				review("2026-11-23", 14, [["harness", "made-up-tag"]]),
				review("2026-11-24", 15, [["instructions", "tests-not-run"]]),
				JSON.stringify({ kind: "fix", date: "2026-11-20", lever: "instructions", tag: "tests-not-run", ref: "weaver#15" }),
			].join("\n"),
			"/r/all.jsonl",
		);
		const patterns = countPatterns(parsed.records);
		assert.equal(patterns.reviews, 4);
		const tests = patterns.rows[0];
		assert.deepEqual(
			{ ...tests, prs: tests.prs.join(",") },
			{ lever: "instructions", tag: "tests-not-run", reviews: 3, prs: "undertext#10,undertext#11,undertext#15", lastSeen: "2026-11-24", known: true, fix: { date: "2026-11-20", ref: "weaver#15", reviewsAfter: 2, seenAfter: 1 } },
		);
		assert.deepEqual(patterns.observed, [{ tag: "edit-loop", reviews: 2, prs: ["undertext#10", "undertext#11"], known: true }]);
		const text = renderPatterns(patterns, ["x.md:3: not valid JSON"]);
		assert.match(text, /\| Instructions \| tests-not-run \*\*recurring\*\* \| 3 \|/);
		assert.match(text, /fix 2026-11-20 \(weaver#15\): in 1 of 2 later review\(s\)/);
		assert.match(text, /made-up-tag \(new\)/);
		assert.match(text, /Tags not in the list .*: made-up-tag\./);
		assert.match(text, /edit-loop: 2 review\(s\).*due for a fix/);
		assert.match(text, /Records skipped:\n- x\.md:3: not valid JSON/);
		assert.equal(countPatterns(parsed.records, 2).reviews, 2, "--last counts the newest reviews");
	});
});

describe("CLI", () => {
	it("prints the patterns of a reviews folder", () => {
		const dir = tempDir("weaver-review-reviews-");
		writeFileSync(join(dir, "2026-11-20-undertext-pr12.md"), ["# Review", "```weaver-review", JSON.stringify({ kind: "review", date: "2026-11-20", repo: "undertext", pr: 12, from: "weaver", findings: [{ lever: "task", tag: "scope-creep" }] }), "```"].join("\n"));
		writeFileSync(join(dir, "notes.txt"), "ignored");
		const result = spawnSync(process.execPath, [SCRIPT, "patterns", "--dir", dir, "--json"], { encoding: "utf-8" });
		assert.equal(result.status, 0, result.stderr);
		const patterns = JSON.parse(result.stdout);
		assert.equal(patterns.reviews, 1);
		assert.equal(patterns.rows[0].tag, "scope-creep");
	});

	it("collects the facts of a pull request with gh, git and Pi's session folder", () => {
		const repo = realpathSync(tempDir("weaver-review-repo-"));
		const git = (args: string[], date: string) =>
			spawnSync("git", args, {
				cwd: repo,
				encoding: "utf-8",
				env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com", GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
			});
		git(["init", "-q", "-b", "main"], "2026-11-20T08:00:00Z");
		const commit = (name: string, date: string) => {
			writeFileSync(join(repo, name), name);
			git(["add", name], date);
			git(["commit", "-q", "-m", name], date);
			return git(["rev-parse", "HEAD"], date).stdout.trim();
		};
		commit("base", "2026-11-20T08:00:00Z");
		const first = commit("a", "2026-11-20T10:00:00Z");
		const head = commit("b", "2026-11-20T11:00:00Z");

		const bin = tempDir("weaver-review-bin-");
		const view = { ...ghJson, headRefOid: head, commits: [{ oid: first, committedDate: "2026-11-20T10:00:00Z" }, { oid: head, committedDate: "2026-11-20T11:00:00Z" }] };
		writeFileSync(join(bin, "view.json"), JSON.stringify(view));
		writeFileSync(join(bin, "gh"), `#!/bin/sh\n[ "$1 $2" = "pr view" ] && exec cat "${join(bin, "view.json")}"\nexit 1\n`);
		chmodSync(join(bin, "gh"), 0o755);

		const sessions = tempDir("weaver-review-pi-");
		mkdirSync(join(sessions, encodeCwd(repo)));
		const file = join(sessions, encodeCwd(repo), "build.jsonl");
		writeFileSync(
			file,
			[
				{ type: "session", cwd: repo, timestamp: "2026-11-20T09:30:00Z" },
				{ type: "message", timestamp: "2026-11-20T11:05:00Z", message: { role: "assistant", model: "m", content: [{ type: "toolCall", id: "c1", name: "write", arguments: { path: "a" } }] } },
			]
				.map((entry) => JSON.stringify(entry))
				.join("\n"),
		);
		const home = tempDir("weaver-review-home-");
		const result = spawnSync(process.execPath, [SCRIPT, "collect", "--from", "weaver", "--pr", "12", "--json"], {
			cwd: repo,
			encoding: "utf-8",
			env: { HOME: home, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, PI_CODING_AGENT_SESSION_DIR: sessions },
		});
		assert.equal(result.status, 0, result.stdout + result.stderr);
		const collected = JSON.parse(result.stdout);
		assert.deepEqual(collected.window, { start: "2026-11-20T08:00:00.000Z", end: "2026-11-20T11:00:00Z", source: "branch-point" });
		assert.deepEqual(
			collected.piSessions.map((session: { file: string; commits: number; edits: number }) => [session.file, session.commits, session.edits]),
			[[file, 2, 1]],
		);
		assert.equal(collected.local.matchesPr, true);
		assert.equal(collected.local.canRunCheck, false, "no .pi/gate.json");
		assert.equal(collected.pr.checks.state, "green");
		assert.deepEqual(collected.aborts, []);

		const env = { HOME: home, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, PI_CODING_AGENT_SESSION_DIR: sessions };
		assert.equal(collected.origin, "weaver");
		assert.equal(collected.originDefault, false);
		const defaulted = spawnSync(process.execPath, [SCRIPT, "collect", "--pr", "12", "--json"], { cwd: repo, encoding: "utf-8", env });
		assert.equal(defaulted.status, 0, defaulted.stdout + defaulted.stderr);
		assert.equal(JSON.parse(defaulted.stdout).origin, "weaver", "without --from the origin is weaver");
		assert.equal(JSON.parse(defaulted.stdout).originDefault, true);
		const text = spawnSync(process.execPath, [SCRIPT, "collect", "--pr", "12"], { cwd: repo, encoding: "utf-8", env });
		assert.match(text.stdout, /^- Origin: weaver \(default, no --from\)$/m);
	});

	it("collects a role-run pull request from the caller's log folder, without a host session", () => {
		// The caller's clone: its folder is named workspace, like every clone of David's orchestrator.
		const repo = join(realpathSync(tempDir("weaver-review-clone-")), "workspace");
		mkdirSync(repo);
		const git = (args: string[], date: string) =>
			spawnSync("git", args, {
				cwd: repo,
				encoding: "utf-8",
				env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com", GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
			});
		git(["init", "-q", "-b", "main"], "2026-11-20T08:00:00Z");
		const commit = (name: string, date: string) => {
			writeFileSync(join(repo, name), name);
			git(["add", name], date);
			git(["commit", "-q", "-m", name], date);
			return git(["rev-parse", "HEAD"], date).stdout.trim();
		};
		commit("base", "2026-11-20T08:00:00Z");
		const first = commit("a", "2026-11-20T10:00:00Z");
		const head = commit("b", "2026-11-20T11:00:00Z");
		const bin = tempDir("weaver-review-bin-");
		const view = { ...ghJson, headRefOid: head, commits: [{ oid: first, committedDate: "2026-11-20T10:00:00Z" }, { oid: head, committedDate: "2026-11-20T11:00:00Z" }] };
		writeFileSync(join(bin, "view.json"), JSON.stringify(view));
		writeFileSync(join(bin, "gh"), `#!/bin/sh\n[ "$1 $2" = "pr view" ] && exec cat "${join(bin, "view.json")}"\nexit 1\n`);
		chmodSync(join(bin, "gh"), 0o755);
		const logs = callerLogs();
		const env = { HOME: tempDir("weaver-review-home-"), PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, PI_CODING_AGENT_SESSION_DIR: tempDir("weaver-review-pi-") };
		const collect = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, "collect", ...args], { cwd: tempDir("weaver-review-elsewhere-"), encoding: "utf-8", env });

		const result = collect("--from", "role-runs", "--role-logs", logs, "--cwd", repo, "--pr", "12", "--json");
		assert.equal(result.status, 0, result.stdout + result.stderr);
		const collected = JSON.parse(result.stdout);
		assert.equal(collected.origin, "role-runs");
		assert.deepEqual(collected.piSessions, []);
		assert.deepEqual(
			collected.roleRuns.map((run: RoleRunLog) => [run.role, run.commits, run.edits, run.ended]),
			[
				["scout", 0, 0, true],
				["worker", 1, 3, true],
				["reviewer", 0, 0, false],
			],
		);
		assert.deepEqual(collected.roleLogs.dirs, [logs]);
		assert.equal(collected.roleLogs.given, true);
		assert.equal(collected.local.matchesPr, true);
		assert.deepEqual(collected.aborts, []);
		assert.match(collected.warnings.join("\n"), /stderr log but no stream/);
		assert.match(collected.warnings.join("\n"), /end without agent_end/);
		assert.equal(result.stdout.includes("secret check output") || result.stdout.includes("the caller's task"), false);

		const text = collect("--from", "role-runs", "--role-logs", logs, "--cwd", repo, "--pr", "12");
		assert.match(text.stdout, /## Role runs in the window/);
		assert.match(text.stdout, /Ready to review: the role runs come from the caller/);

		// Without --role-logs: ${PI_RUN_LOG_DIR:-<weaver>/runs}, runs whose id names the clone's folder.
		const byName = spawnSync(process.execPath, [SCRIPT, "collect", "--from", "role-runs", "--cwd", repo, "--pr", "12", "--json"], { encoding: "utf-8", env: { ...env, PI_RUN_LOG_DIR: logs } });
		assert.equal(byName.status, 0, byName.stdout + byName.stderr);
		assert.equal(JSON.parse(byName.stdout).roleRuns.length, 3);
		assert.equal(JSON.parse(byName.stdout).roleLogs.given, false);

		const none = collect("--from", "role-runs", "--role-logs", join(logs, "job-41"), "--cwd", repo, "--pr", "12");
		assert.equal(none.status, 1, "no role run in the window");
		assert.match(none.stdout, /Cannot review:\n- no role run in .*job-41 overlaps the window/);
		assert.equal(collect("--from", "role-runs", "--role-logs", join(logs, "typo"), "--cwd", repo, "--pr", "12").status, 1);
	});

	it("takes --role-logs only with --from role-runs, and --from for patterns", () => {
		const wrong = spawnSync(process.execPath, [SCRIPT, "collect", "--role-logs", "/tmp"], { encoding: "utf-8" });
		assert.equal(wrong.status, 2);
		assert.match(wrong.stderr, /--role-logs needs --from role-runs/);
		assert.equal(spawnSync(process.execPath, [SCRIPT, "collect", "--from", "cursor", "--role-logs", "/tmp"], { encoding: "utf-8" }).status, 2);
		assert.equal(spawnSync(process.execPath, [SCRIPT, "collect", "--from", "role-runs", "--role-logs"], { encoding: "utf-8" }).status, 2);
		const dir = tempDir("weaver-review-reviews-");
		const record = (pr: number, from: string) => JSON.stringify({ kind: "review", date: "2026-11-20", repo: "undertext", pr, from, findings: [{ lever: "task", tag: "scope-creep" }] });
		writeFileSync(join(dir, "reviews.jsonl"), `${record(12, "weaver")}\n${record(13, "role-runs")}\n`);
		const result = spawnSync(process.execPath, [SCRIPT, "patterns", "--dir", dir, "--from", "role-runs", "--json"], { encoding: "utf-8" });
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(JSON.parse(result.stdout).rows[0].prs, ["undertext#13"]);
		assert.equal(spawnSync(process.execPath, [SCRIPT, "patterns", "--dir", dir, "--from", "pi"], { encoding: "utf-8" }).status, 2);
	});

	it("rejects unknown commands, arguments and a bad --last", () => {
		assert.equal(spawnSync(process.execPath, [SCRIPT, "review"], { encoding: "utf-8" }).status, 2);
		assert.equal(spawnSync(process.execPath, [SCRIPT, "collect", "--frm", "weaver"], { encoding: "utf-8" }).status, 2);
		const pi = spawnSync(process.execPath, [SCRIPT, "collect", "--from", "pi"], { encoding: "utf-8" });
		assert.equal(pi.status, 2);
		assert.match(pi.stderr, /--from expects weaver, cursor or role-runs, got pi/);
		assert.equal(spawnSync(process.execPath, [SCRIPT, "patterns", "--last", "0"], { encoding: "utf-8" }).status, 2);
		assert.equal(spawnSync(process.execPath, [SCRIPT, "collect", "--since", "yesterday-ish"], { encoding: "utf-8" }).status, 2);
	});
});
