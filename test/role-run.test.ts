import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import {
	allowedModels,
	expandTemplate,
	isRole,
	isThinkingLevel,
	isValidBaseRef,
	KB_ROLES,
	KB_TOOLS,
	parseFrontmatter,
	piArgs,
	planRoleRun,
	READ_ONLY_ROLES,
	type RepoState,
	readOnlyReport,
	readOnlyVerdict,
	type RoleOptions,
	RoleRunError,
	roleMessage,
	roleSource,
	TASK_HEADING,
} from "../extensions/lib/role-run.ts";

const WEAVER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FLASH = "openrouter/deepseek/deepseek-v4.1-flash-1017";
const GLM = "openrouter/z-ai/glm-5.3";
const KIMI = "openrouter/moonshotai/kimi-k3.1-pro";

/** Reads the checkout's own files, as scripts/role-args.ts does. */
const repoFile = (path: string) => readFileSync(join(WEAVER, path), "utf-8");
const body = (path: string) => parseFrontmatter(repoFile(path)).body;
const plan = (options: RoleOptions) => planRoleRun(options, repoFile);

/** A read function over a map of files, for role files the checkout does not have. */
function files(overrides: Record<string, string>) {
	return (path: string) => overrides[path] ?? repoFile(path);
}

function rejects(options: RoleOptions, message: RegExp, read = repoFile) {
	assert.throws(() => planRoleRun(options, read), (error: unknown) => error instanceof RoleRunError && message.test(error.message));
}

describe("parseFrontmatter", () => {
	it("reads the key: value lines and trims the body, as Pi does", () => {
		const parsed = parseFrontmatter('---\nname: scout\ntools: read, grep\nargument-hint: "[base]"\n---\n\nYou are `scout`.\n\n');
		assert.deepEqual(parsed.fields, { name: "scout", tools: "read, grep", "argument-hint": "[base]" });
		assert.equal(parsed.body, "You are `scout`.");
	});

	it("accepts CRLF line ends and a byte order mark", () => {
		const parsed = parseFrontmatter("﻿---\r\nmodel: x\r\n---\r\nbody\r\n");
		assert.deepEqual(parsed.fields, { model: "x" });
		assert.equal(parsed.body, "body");
	});

	it("keeps colons in values and strips matching quotes only", () => {
		const parsed = parseFrontmatter("---\ndescription: a: b\nquoted: 'x'\nmixed: \"y'\n---\n");
		assert.deepEqual(parsed.fields, { description: "a: b", quoted: "x", mixed: "\"y'" });
	});

	it("returns no fields for a file without frontmatter", () => {
		assert.deepEqual(parseFrontmatter("just text\n"), { fields: {}, body: "just text" });
		assert.deepEqual(parseFrontmatter("---\nno end\n"), { fields: {}, body: "---\nno end" });
	});

	it("reads every role file of the checkout", () => {
		for (const role of ["scout", "planner", "worker"]) {
			const { fields, body } = parseFrontmatter(repoFile(`agent/agents/${role}.md`));
			assert.equal(fields.name, role);
			assert.equal(fields.systemPromptMode, "replace");
			assert.match(body, new RegExp(`^You are \`${role}\``));
		}
	});
});

describe("allowedModels", () => {
	it("is enabledModels from agent/settings.json without the router", () => {
		assert.deepEqual(allowedModels(JSON.parse(repoFile("agent/settings.json"))), [FLASH, GLM, KIMI]);
	});

	it("leaves out every model of the router provider and ignores entries that are no strings", () => {
		assert.deepEqual(allowedModels({ enabledModels: ["router/escalate", "router/other", "openrouter/a/b", 3] }), ["openrouter/a/b"]);
	});

	it("is empty without enabledModels", () => {
		assert.deepEqual(allowedModels({}), []);
		assert.deepEqual(allowedModels(null), []);
		assert.deepEqual(allowedModels({ enabledModels: "openrouter/a/b" }), []);
	});
});

describe("isRole and isThinkingLevel", () => {
	it("knows the four roles", () => {
		for (const role of ["scout", "planner", "worker", "reviewer"]) assert.ok(isRole(role), role);
		for (const role of ["", "Scout", "oracle", "worker "]) assert.ok(!isRole(role), role);
		assert.deepEqual(READ_ONLY_ROLES, ["scout", "planner", "reviewer"]);
	});

	it("knows Pi's thinking levels", () => {
		for (const level of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) assert.ok(isThinkingLevel(level), level);
		for (const level of ["", "HIGH", "maximum", "none"]) assert.ok(!isThinkingLevel(level), level);
	});

	it("builds scout, planner and worker from agent/agents, reviewer from prompts/review.md", () => {
		assert.equal(roleSource("scout"), "agent/agents/scout.md");
		assert.equal(roleSource("worker"), "agent/agents/worker.md");
		assert.equal(roleSource("reviewer"), "prompts/review.md");
	});
});

describe("isValidBaseRef", () => {
	const valid = ["main", "origin/main", "feat/role-runs", "release-1.2", "v1.0.0", "a_b", "0123abc", "49cda7f2e1"];
	const invalid = [
		"",
		"-main",
		"--output=x",
		".hidden",
		"feat/.hidden",
		"main.lock",
		"feat/x.lock",
		"a..b",
		"a//b",
		"/main",
		"main/",
		"main.",
		"HEAD~1",
		"main^",
		"a:b",
		"a b",
		"a?b",
		"a*b",
		"a[b",
		"a\\b",
		"@",
		"a@{1}",
		"main;rm",
		"main$(id)",
		"main`id`",
		"main\nx",
		"x'y",
	];

	it("accepts plain branch, remote and commit names", () => {
		for (const ref of valid) assert.ok(isValidBaseRef(ref), ref);
	});

	it("rejects what git rejects, options and shell syntax", () => {
		for (const ref of invalid) assert.ok(!isValidBaseRef(ref), JSON.stringify(ref));
	});

	it("accepts nothing that git check-ref-format --allow-onelevel refuses", () => {
		for (const ref of [...valid, ...invalid].filter(isValidBaseRef)) {
			const git = spawnSync("git", ["check-ref-format", "--allow-onelevel", ref]);
			assert.equal(git.status, 0, `git refuses ${ref}`);
		}
	});
});

describe("expandTemplate", () => {
	it("substitutes positional arguments and defaults as Pi does", () => {
		assert.equal(expandTemplate("since `${1:-main}`, base $1", ["dev"]), "since `dev`, base dev");
		assert.equal(expandTemplate("since `${1:-main}`, base [$1]", []), "since `main`, base []");
		assert.equal(expandTemplate("all: $@ / $ARGUMENTS / ${@:-none}", ["a", "b"]), "all: a b / a b / a b");
		assert.equal(expandTemplate("${@:-none} ${@:2} ${@:1:1}", []), "none  ");
		assert.equal(expandTemplate("${@:2} ${@:1:1}", ["a", "b", "c"]), "b c a");
	});

	it("does not substitute inside argument values", () => {
		assert.equal(expandTemplate("$1 $2", ["$2", "x"]), "$2 x");
	});

	it("gives the review prompt for a base ref", () => {
		const review = expandTemplate(body("prompts/review.md"), ["origin/main"]);
		assert.match(review, /^Review the changes on this branch since it left `origin\/main`, committed or not\./);
		assert.match(review, /`git merge-base origin\/main HEAD`/);
		assert.doesNotMatch(review, /\$\{|\$1/);
	});
});

describe("planRoleRun", () => {
	it("takes the role file's model, thinking and tools by default", () => {
		const scout = plan({ role: "scout" });
		assert.equal(scout.model, FLASH);
		assert.equal(scout.thinking, "low");
		assert.deepEqual(scout.tools, ["read", "grep", "find", "ls", "bash", "mcp__kb__query", "mcp__kb__get", "tool_search"]);
		assert.equal(scout.knowledgeBase, true);
		assert.equal(scout.readOnly, true);
		assert.equal(scout.systemPrompt, body("agent/agents/scout.md"));
		assert.equal(scout.skills, false);
		assert.equal(scout.contextFiles, true);
		assert.equal(scout.base, undefined);

		const planner = plan({ role: "planner" });
		assert.equal(planner.model, GLM);
		assert.equal(planner.thinking, "max");
		assert.deepEqual(planner.tools, ["read", "grep", "find", "ls", "mcp__kb__query", "mcp__kb__get", "tool_search"]);
		assert.equal(planner.readOnly, true);
	});

	it("drops the tools only pi-subagents provides and keeps the worker's skills", () => {
		const worker = plan({ role: "worker" });
		assert.equal(worker.model, FLASH);
		assert.equal(worker.thinking, "high");
		assert.deepEqual(worker.tools, ["read", "grep", "find", "ls", "bash", "edit", "write", "mcp__kb__query", "mcp__kb__get", "tool_search"]);
		assert.equal(worker.readOnly, false);
		assert.equal(worker.skills, true);
	});

	it("runs the reviewer as /review on Kimi K3.1 Pro at max against main, with Pi's system prompt", () => {
		const reviewer = plan({ role: "reviewer" });
		assert.equal(reviewer.model, KIMI);
		assert.equal(reviewer.thinking, "max");
		assert.equal(reviewer.base, "main");
		assert.deepEqual(reviewer.tools, ["read", "grep", "find", "ls", "bash"]);
		assert.equal(reviewer.knowledgeBase, false);
		assert.equal(reviewer.readOnly, true);
		assert.equal(reviewer.systemPrompt, undefined);
		assert.equal(reviewer.skills, true);
		assert.equal(reviewer.contextFiles, true);
		assert.equal(reviewer.reviewPrompt, expandTemplate(body("prompts/review.md"), ["main"]));
	});

	it("takes the caller's model, thinking and base", () => {
		const scout = plan({ role: "scout", model: KIMI, thinking: "xhigh" });
		assert.equal(scout.model, KIMI);
		assert.equal(scout.thinking, "xhigh");
		const reviewer = plan({ role: "reviewer", model: GLM, thinking: "high", base: "origin/main" });
		assert.deepEqual([reviewer.model, reviewer.thinking, reviewer.base], [GLM, "high", "origin/main"]);
		assert.match(reviewer.reviewPrompt ?? "", /since it left `origin\/main`/);
	});

	it("refuses an unknown role", () => {
		rejects({ role: "oracle" }, /--role must be one of scout, planner, worker, reviewer/);
		rejects({ role: "" }, /--role must be one of/);
	});

	it("refuses a model outside enabledModels and names the allowed ones", () => {
		for (const model of ["router/escalate", "openrouter/openai/gpt-5", "glm", "z-ai/glm-5.3", `${GLM}:high`]) {
			rejects({ role: "planner", model }, new RegExp(`--model ${model.replace(/[/.]/g, "\\$&")} is not allowed; use one of ${FLASH}, ${GLM}, ${KIMI}`));
		}
	});

	it("refuses an unknown thinking level", () => {
		rejects({ role: "worker", thinking: "maximum" }, /--thinking must be one of off, minimal, low, medium, high, xhigh, max/);
	});

	it("takes --base only for the reviewer, and only a valid ref", () => {
		for (const role of ["scout", "planner", "worker"]) rejects({ role, base: "main" }, /--base only works with --role reviewer/);
		rejects({ role: "reviewer", base: "main;rm -rf ." }, /--base main;rm -rf \. is not a valid ref/);
		rejects({ role: "reviewer", base: "-x" }, /not a valid ref/);
	});

	it("refuses role files that would break the role's contract", () => {
		const scout = repoFile("agent/agents/scout.md");
		const withScout = (content: string) => files({ "agent/agents/scout.md": content });
		rejects({ role: "scout" }, /agent\/agents\/scout\.md: scout is read-only but lists write/, withScout(scout.replace("tools: read,", "tools: write, read,")));
		rejects({ role: "scout" }, /agent\/agents\/scout\.md: scout is read-only but lists edit/, withScout(scout.replace("tools: read,", "tools: edit, read,")));
		rejects({ role: "scout" }, /systemPromptMode must be replace/, withScout(scout.replace("systemPromptMode: replace", "systemPromptMode: append")));
		rejects({ role: "scout" }, /lists no tools/, withScout(scout.replace(/^tools: .*$/m, "tools: contact_supervisor")));
		rejects({ role: "scout" }, /has no model/, withScout(scout.replace(/^model: .*$/m, "")));
		rejects({ role: "scout" }, /^agent\/agents\/scout\.md: model openrouter\/openai\/gpt-5 is not allowed/, withScout(scout.replace(FLASH, "openrouter/openai/gpt-5")));
		rejects({ role: "scout" }, /^agent\/agents\/scout\.md: thinking must be one of/, withScout(scout.replace("thinking: low", "thinking: lots")));
		rejects({ role: "scout" }, /has no system prompt/, withScout(scout.replace(/\n---\n[\s\S]*$/, "\n---\n")));
	});

	it("turns context files off only for inheritProjectContext: false", () => {
		const scout = repoFile("agent/agents/scout.md").replace("inheritProjectContext: true", "inheritProjectContext: false");
		assert.equal(planRoleRun({ role: "scout" }, files({ "agent/agents/scout.md": scout })).contextFiles, false);
	});
});

describe("the knowledge base in role runs (docs/tasks/qmd-kb.md)", () => {
	it("gives scout, planner and worker query, get and tool_search, and the reviewer never", () => {
		assert.deepEqual(KB_ROLES, ["scout", "planner", "worker"]);
		assert.deepEqual(KB_TOOLS, ["mcp__kb__query", "mcp__kb__get", "tool_search"]);
		for (const role of ["scout", "planner", "worker"]) {
			for (const model of [FLASH, GLM, KIMI]) {
				const run = plan({ role, model });
				assert.equal(run.knowledgeBase, true, role);
				for (const tool of KB_TOOLS) assert.equal(run.tools.filter((name) => name === tool).length, 1, `${role}: ${tool} once`);
			}
		}
		for (const options of [{ role: "reviewer" }, { role: "reviewer", model: FLASH, thinking: "low", base: "origin/main" }]) {
			const reviewer = plan(options);
			assert.equal(reviewer.knowledgeBase, false);
			assert.deepEqual(
				reviewer.tools.filter((tool) => tool.startsWith("mcp") || tool === "tool_search"),
				[],
			);
		}
	});

	it("adds the tools in role runs only: the role files list none, so interactive subagents start while QMD is down", () => {
		for (const role of ["scout", "planner", "worker", "reviewer"]) {
			const { fields } = parseFrontmatter(repoFile(`agent/agents/${role}.md`));
			assert.doesNotMatch(fields.tools ?? "", /mcp|tool_search/, `agent/agents/${role}.md`);
		}
	});

	it("does not add a tool twice when a role file already lists it", () => {
		const scout = repoFile("agent/agents/scout.md").replace("tools: read, grep, find, ls, bash", "tools: read, tool_search, mcp__kb__query");
		const run = planRoleRun({ role: "scout" }, files({ "agent/agents/scout.md": scout }));
		assert.deepEqual(run.tools, ["read", "tool_search", "mcp__kb__query", "mcp__kb__get"]);
	});
});

describe("piArgs", () => {
	const task = "Find where the session report counts gates.";
	const common = (model: string, thinking: string, tools: string) => [
		"--mode",
		"json",
		"--approve",
		"--session-dir",
		"/sessions",
		"--model",
		model,
		"--thinking",
		thinking,
		"--tools",
		tools,
	];

	it("scout: its body as system prompt, read-only tools, no skills, the task as the message", () => {
		assert.deepEqual(piArgs(plan({ role: "scout" }), task), [
			...common(FLASH, "low", "read,grep,find,ls,bash,mcp__kb__query,mcp__kb__get,tool_search"),
			"--system-prompt",
			body("agent/agents/scout.md"),
			"--no-skills",
			"--",
			task,
		]);
	});

	it("planner: GLM 5.3 at max by default, no bash", () => {
		assert.deepEqual(piArgs(plan({ role: "planner" }), task), [
			...common(GLM, "max", "read,grep,find,ls,mcp__kb__query,mcp__kb__get,tool_search"),
			"--system-prompt",
			body("agent/agents/planner.md"),
			"--no-skills",
			"--",
			task,
		]);
	});

	it("worker: edit and write, skills on", () => {
		assert.deepEqual(piArgs(plan({ role: "worker", model: GLM, thinking: "medium" }), task), [
			...common(GLM, "medium", "read,grep,find,ls,bash,edit,write,mcp__kb__query,mcp__kb__get,tool_search"),
			"--system-prompt",
			body("agent/agents/worker.md"),
			"--",
			task,
		]);
	});

	it("reviewer: Pi's system prompt, no MCP server, the review prompt followed by the task", () => {
		const reviewer = plan({ role: "reviewer", base: "origin/main" });
		const message = `${expandTemplate(body("prompts/review.md"), ["origin/main"])}\n\n${TASK_HEADING}\n${task}`;
		assert.deepEqual(piArgs(reviewer, task), [...common(KIMI, "max", "read,grep,find,ls,bash"), "--no-mcp", "--", message]);
		assert.equal(roleMessage(reviewer, task), message);
	});

	it("never declares edit or write for a read-only role, whatever the caller picks", () => {
		for (const role of READ_ONLY_ROLES) {
			for (const model of [FLASH, GLM, KIMI]) {
				const args = piArgs(plan({ role, model, thinking: "high" }), task);
				const tools = args[args.indexOf("--tools") + 1].split(",");
				assert.ok(!tools.includes("edit") && !tools.includes("write"), `${role} on ${model}: ${tools}`);
			}
		}
	});

	it("switches MCP off exactly for the runs without the knowledge base", () => {
		for (const role of ["scout", "planner", "worker", "reviewer"]) {
			const run = plan({ role });
			assert.equal(piArgs(run, task).includes("--no-mcp"), !run.knowledgeBase, role);
		}
	});

	it("passes a task that looks like an option as the message", () => {
		const args = piArgs(plan({ role: "scout" }), "--help");
		assert.deepEqual(args.slice(-2), ["--", "--help"]);
		assert.equal(roleMessage(plan({ role: "worker" }), "--help"), "--help");
	});
});

describe("readOnlyVerdict and readOnlyReport", () => {
	const state = (head: string | undefined, paths: Record<string, string>): RepoState => ({ head, worktree: new Map(Object.entries(paths)) });
	const clean = state("a".repeat(40), { "dirty.ts": " M:x", "old.log": "??:y" });

	it("finds nothing when HEAD and the working tree are as before", () => {
		const verdict = readOnlyVerdict(clean, state("a".repeat(40), { "dirty.ts": " M:x", "old.log": "??:y" }));
		assert.deepEqual(verdict, { tracked: [], untracked: [] });
		assert.deepEqual(readOnlyReport("scout", verdict), { status: 0, lines: ["=== read-only exit: 0"] });
	});

	it("reports a moved HEAD with both commits, shortened", () => {
		const verdict = readOnlyVerdict(clean, state("b".repeat(40), { "dirty.ts": " M:x", "old.log": "??:y" }));
		assert.deepEqual(verdict.headMoved, { from: "a".repeat(40), to: "b".repeat(40) });
		const report = readOnlyReport("reviewer", verdict);
		assert.equal(report.status, 4);
		assert.deepEqual(report.lines, ["=== read-only: reviewer moved HEAD from aaaaaaa to bbbbbbb", "=== read-only exit: 4"]);
	});

	it("counts changed, staged, deleted and further edited tracked files, by path", () => {
		const before = state("h", { "dirty.ts": " M:1", "staged.ts": "A :2" });
		const after = state("h", { "dirty.ts": " M:3", "new.ts": " M:4", "gone.ts": " D:missing", "staged.ts": "AM:5" });
		const verdict = readOnlyVerdict(before, after);
		assert.deepEqual(verdict.tracked, ["dirty.ts", "gone.ts", "new.ts", "staged.ts"]);
		assert.deepEqual(verdict.untracked, []);
		assert.deepEqual(readOnlyReport("scout", verdict), {
			status: 4,
			lines: ["=== read-only: scout changed 4 tracked files:", "  dirty.ts", "  gone.ts", "  new.ts", "  staged.ts", "=== read-only exit: 4"],
		});
	});

	it("only warns about untracked files, new, changed or removed", () => {
		const before = state("h", { "old.log": "??:1", "tmp.txt": "??:2" });
		const after = state("h", { "old.log": "??:9", ".cache/x": "??:3" });
		const verdict = readOnlyVerdict(before, after);
		assert.deepEqual(verdict, { tracked: [], untracked: [".cache/x", "old.log", "tmp.txt"] });
		assert.deepEqual(readOnlyReport("reviewer", verdict), {
			status: 0,
			lines: ["=== read-only: warning: reviewer left 3 untracked files new or changed (not an error):", "  .cache/x", "  old.log", "  tmp.txt", "=== read-only exit: 0"],
		});
	});

	it("counts an untracked file that was added to the index as tracked", () => {
		const verdict = readOnlyVerdict(state("h", { "new.ts": "??:1" }), state("h", { "new.ts": "A :1" }));
		assert.deepEqual(verdict, { tracked: ["new.ts"], untracked: [] });
	});

	it("treats a first commit in an empty repository as a moved HEAD", () => {
		assert.deepEqual(readOnlyVerdict(state(undefined, {}), state("c".repeat(40), {})).headMoved, { from: undefined, to: "c".repeat(40) });
		assert.match(readOnlyReport("scout", readOnlyVerdict(state(undefined, {}), state("c".repeat(40), {}))).lines[0], /moved HEAD from \(no commit\) to ccccccc/);
	});

	it("names at most 50 paths and counts the rest", () => {
		const after = state("h", Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`f${String(index).padStart(2, "0")}.ts`, " M:1"])));
		const report = readOnlyReport("planner", readOnlyVerdict(state("h", {}), after));
		assert.equal(report.status, 4);
		assert.equal(report.lines.length, 1 + 50 + 1 + 1);
		assert.equal(report.lines[0], "=== read-only: planner changed 60 tracked files:");
		assert.equal(report.lines[51], "  … and 10 more");
	});
});
