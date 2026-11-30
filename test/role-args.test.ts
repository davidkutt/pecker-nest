/**
 * scripts/role-args.ts, the command line docker/pi-run.sh and docker/task.sh use for role runs.
 * The rules themselves are tested in role-run.test.ts; this covers what the scripts read back.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";
import { parseFrontmatter, TASK_HEADING } from "../extensions/lib/role-run.ts";

const WEAVER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(WEAVER, "scripts/role-args.ts");
const FLASH = "openrouter/deepseek/deepseek-v4.1-flash-1017";
const GLM = "openrouter/z-ai/glm-5.3";
const KIMI = "openrouter/moonshotai/kimi-k3.1-pro";

function roleArgs(args: string[], env: Record<string, string> = {}, cwd = WEAVER) {
	return spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf-8", env: { PATH: process.env.PATH, ...env } });
}

const dirs: string[] = [];
after(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A scratch repository with one commit, one tracked file and one untracked file. */
function scratchRepo() {
	const dir = mkdtempSync(join(tmpdir(), "weaver-role-args-"));
	dirs.push(dir);
	const git = (...args: string[]) => spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: dir, encoding: "utf-8" });
	writeFileSync(join(dir, "value.txt"), "ok\n");
	git("init", "-q");
	git("add", "-A");
	git("commit", "-qm", "init");
	writeFileSync(join(dir, "old.log"), "x\n");
	// Outside the repository, as task.sh keeps it, so the snapshot itself is no change.
	const outside = mkdtempSync(join(tmpdir(), "weaver-role-args-snapshot-"));
	dirs.push(outside);
	return { dir, git, snapshot: join(outside, "before.json") };
}

describe("scripts/role-args.ts check", () => {
	it("prints model, thinking and access with the role's defaults", () => {
		const scout = roleArgs(["check"], { PI_RUN_ROLE: "scout" });
		assert.equal(scout.status, 0, scout.stderr);
		assert.equal(scout.stdout, `${FLASH} low read-only\n`);
		assert.equal(roleArgs(["check"], { PI_RUN_ROLE: "worker" }).stdout, `${FLASH} high writer\n`);
		assert.equal(roleArgs(["check"], { PI_RUN_ROLE: "planner" }).stdout, `${GLM} max read-only\n`);
	});

	it("adds the base for the reviewer and takes the caller's values", () => {
		assert.equal(roleArgs(["check"], { PI_RUN_ROLE: "reviewer" }).stdout, `${KIMI} max read-only main\n`);
		const picked = roleArgs(["check"], { PI_RUN_ROLE: "reviewer", PI_RUN_MODEL: GLM, PI_RUN_THINKING: "high", PI_RUN_BASE: "origin/main" });
		assert.equal(picked.stdout, `${GLM} high read-only origin/main\n`);
	});

	it("treats empty variables as unset", () => {
		const run = roleArgs(["check"], { PI_RUN_ROLE: "scout", PI_RUN_MODEL: "", PI_RUN_THINKING: "", PI_RUN_BASE: "" });
		assert.equal(run.status, 0, run.stderr);
		assert.equal(run.stdout, `${FLASH} low read-only\n`);
	});

	it("exits 64 with the reason for a wrong call, and prints nothing on stdout", () => {
		const run = roleArgs(["check"], { PI_RUN_ROLE: "scout", PI_RUN_MODEL: "router/escalate" });
		assert.equal(run.status, 64);
		assert.equal(run.stdout, "");
		assert.match(run.stderr, /^error: --model router\/escalate is not allowed; use one of /);
		assert.equal(roleArgs(["check"]).status, 64, "no role at all");
	});

	it("exits 64 with its usage for an unknown command", () => {
		const run = roleArgs(["frobnicate"], { PI_RUN_ROLE: "scout" });
		assert.equal(run.status, 64);
		assert.match(run.stderr, /^usage: node scripts\/role-args\.ts/);
	});
});

describe("scripts/role-args.ts args", () => {
	/** Splits the NUL-terminated output the way task.sh reads it. */
	const split = (stdout: string) => {
		assert.ok(stdout.endsWith("\0"), "every argument ends with a NUL byte, the last one too");
		return stdout.slice(0, -1).split("\0");
	};

	it("prints Pi's arguments for a role, NUL-separated, with multi-line prompts intact", () => {
		const run = roleArgs(["args", "find the gate\nand its tests"], { PI_RUN_ROLE: "scout", PI_RUN_THINKING: "medium" });
		assert.equal(run.status, 0, run.stderr);
		const args = split(run.stdout);
		const scout = parseFrontmatter(readFileSync(join(WEAVER, "agent/agents/scout.md"), "utf-8")).body;
		assert.deepEqual(args, [
			"--mode",
			"json",
			"--approve",
			"--session-dir",
			"/sessions",
			"--model",
			FLASH,
			"--thinking",
			"medium",
			"--tools",
			"read,grep,find,ls,bash,mcp__kb__query,mcp__kb__get,tool_search",
			"--system-prompt",
			scout,
			"--no-skills",
			"--",
			"find the gate\nand its tests",
		]);
	});

	it("gives the reviewer the review prompt and the task as one message", () => {
		const args = split(roleArgs(["args", "add a greeting"], { PI_RUN_ROLE: "reviewer", PI_RUN_BASE: "origin/main" }).stdout);
		const message = args.at(-1) ?? "";
		assert.match(message, /^Review the changes on this branch since it left `origin\/main`/);
		assert.ok(message.endsWith(`\n\n${TASK_HEADING}\nadd a greeting`));
		assert.ok(!args.includes("--system-prompt"));
		assert.ok(args.includes("--no-mcp"), "the reviewer never reaches the knowledge base");
		assert.equal(args[args.indexOf("--tools") + 1], "read,grep,find,ls,bash");
	});

	it("exits 64 without a task or for a wrong call", () => {
		assert.equal(roleArgs(["args"], { PI_RUN_ROLE: "scout" }).status, 64);
		assert.equal(roleArgs(["args", ""], { PI_RUN_ROLE: "scout" }).status, 64);
		const wrong = roleArgs(["args", "t"], { PI_RUN_ROLE: "scout", PI_RUN_BASE: "main" });
		assert.equal(wrong.status, 64);
		assert.equal(wrong.stdout, "", "nothing for task.sh to read");
	});
});

describe("scripts/role-args.ts snapshot and compare", () => {
	const scout = { PI_RUN_ROLE: "scout" };

	it("passes a run that changed nothing", () => {
		const { dir, snapshot } = scratchRepo();
		assert.equal(roleArgs(["snapshot", snapshot], scout, dir).status, 0);
		const run = roleArgs(["compare", snapshot], scout, dir);
		assert.equal(run.status, 0, run.stderr);
		assert.equal(run.stderr, "=== read-only exit: 0\n");
		assert.equal(run.stdout, "");
	});

	it("exits 4 and names the path for a changed tracked file", () => {
		const { dir, snapshot } = scratchRepo();
		roleArgs(["snapshot", snapshot], scout, dir);
		writeFileSync(join(dir, "value.txt"), "changed\n");
		const run = roleArgs(["compare", snapshot], scout, dir);
		assert.equal(run.status, 4);
		assert.equal(run.stderr, "=== read-only: scout changed 1 tracked file:\n  value.txt\n=== read-only exit: 4\n");
	});

	it("exits 4 for a commit, even one that leaves the working tree clean", () => {
		const { dir, git, snapshot } = scratchRepo();
		roleArgs(["snapshot", snapshot], { PI_RUN_ROLE: "reviewer" }, dir);
		git("commit", "-q", "--allow-empty", "-m", "sneaky");
		const run = roleArgs(["compare", snapshot], { PI_RUN_ROLE: "reviewer" }, dir);
		assert.equal(run.status, 4);
		assert.match(run.stderr, /^=== read-only: reviewer moved HEAD from [0-9a-f]{7} to [0-9a-f]{7}\n=== read-only exit: 4\n$/);
	});

	it("only warns about new untracked files", () => {
		const { dir, snapshot } = scratchRepo();
		roleArgs(["snapshot", snapshot], scout, dir);
		writeFileSync(join(dir, ".cache"), "x\n");
		const run = roleArgs(["compare", snapshot], scout, dir);
		assert.equal(run.status, 0, run.stderr);
		assert.match(run.stderr, /warning: scout left 1 untracked file new or changed \(not an error\):\n  \.cache\n=== read-only exit: 0\n$/);
	});

	it("warns and passes outside a git repository", () => {
		const dir = mkdtempSync(join(tmpdir(), "weaver-role-args-plain-"));
		dirs.push(dir);
		const snapshot = join(dir, "snapshot.json");
		assert.equal(roleArgs(["snapshot", snapshot], scout, dir).status, 0);
		const run = roleArgs(["compare", snapshot], scout, dir);
		assert.equal(run.status, 0);
		assert.equal(run.stderr, "=== read-only: warning: not a git repository, the read-only check did not run\n=== read-only exit: 0\n");
	});

	it("needs a file", () => {
		assert.equal(roleArgs(["snapshot"], scout).status, 64);
		assert.equal(roleArgs(["compare"], scout).status, 64);
	});
});
