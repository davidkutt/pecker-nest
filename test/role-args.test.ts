/**
 * scripts/role-args.ts, the command line docker/pi-run.sh and docker/task.sh use for role runs.
 * The rules themselves are tested in role-run.test.ts; this covers what the scripts read back.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const WEAVER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(WEAVER, "scripts/role-args.ts");
const FLASH = "openrouter/deepseek/deepseek-v4.1-flash-1017";
const GLM = "openrouter/z-ai/glm-5.3";
const KIMI = "openrouter/moonshotai/kimi-k3.1-pro";

function roleArgs(args: string[], env: Record<string, string> = {}, cwd = WEAVER) {
	return spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf-8", env: { PATH: process.env.PATH, ...env } });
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
