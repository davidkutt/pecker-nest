/**
 * Headless container check (acceptance tests 10 and 11): docker/pi-run.sh runs a task in the
 * weaver image against a scratch repository, with the scripted OpenRouter mock on the host.
 * The model breaks the gate once, repairs it, and tries to read a host path outside the repo.
 *
 * Then one role run per role (pi-run.sh --role): the model and reasoning effort the mock receives
 * (the caller's or the role's default), the system prompt (the role file's body; Pi's own for the
 * reviewer), the declared tools (never edit or write for scout, planner and reviewer), the review
 * prompt followed by the task, a scripted write in a read-only role that ends with exit 4, and a
 * model outside enabledModels that ends with exit 64 before Docker starts.
 *
 * The knowledge base: the image's own mcp.json points kb at host.docker.internal:8181 (QMD on the
 * host). The runs here get a copy that points at a QMD mock on this host instead, so they do not
 * depend on a QMD running on the machine; scout, planner and worker get its tools, the scout's
 * query reaches it, the reviewer never contacts it. Whether Docker Desktop forwards
 * host.docker.internal to a service on the Mac's loopback is test 14, by hand.
 *
 *   scripts/build-image.sh
 *   node test/e2e/docker.ts
 *
 * The test runs from a working tree that may be ahead of the image or have uncommitted changes,
 * so it sets PI_RUN_ALLOW_STALE_IMAGE=1; test/pi-run.test.ts covers the stale-image check itself.
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFrontmatter, planRoleRun, roleMessage } from "../../extensions/lib/role-run.ts";
import { containerMcpConfig, type McpConfig } from "../../scripts/container-config.ts";
import { MockOpenRouter, type Reply } from "./mock-openrouter.ts";
import { MockQmd } from "./mock-qmd.ts";

const WEAVER = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const HOST_ONLY_PATH = join(WEAVER, "package.json");
const FLASH = "openrouter/deepseek/deepseek-v4.1-flash-1017";
const KIMI = "openrouter/moonshotai/kimi-k3.1-pro";
/** What scout, planner and worker get on top of their role file's tools while kb answers; get comes through tool_search. */
const KB = ["mcp__kb__query", "tool_search"];
const IMAGE = process.env.PI_IMAGE ?? "weaver-pi";
const root = mkdtempSync(join(tmpdir(), "weaver-docker-"));

const write = (content: string): Reply => ({ tools: [{ name: "write", input: { path: "value.txt", content } }] });
const bash = (command: string): Reply => ({ tools: [{ name: "bash", input: { command } }] });
const mock = new MockOpenRouter((request) => {
	const step = request.stepInScenario;
	switch (request.scenario) {
		// The scout looks the task up in the knowledge base first, as a role run can.
		case "role-scout":
			if (step === 0 && request.toolNames.includes("mcp__kb__query")) {
				return { tools: [{ name: "mcp__kb__query", input: { searches: [{ type: "lex", query: "value.txt check" }], collections: ["field-guide"] } }] };
			}
			return { text: `${request.scenario} report` };
		case "role-planner":
			return { text: `${request.scenario} report` };
		// The check command of a review can leave caches behind: only a warning.
		case "role-reviewer":
			return step === 0 ? bash("touch .review-cache") : { text: "No issues found.\n\nMerge verdict: OK" };
		case "role-scout-write":
			return step === 0 ? bash("echo changed > value.txt") : { text: "changed value.txt" };
		case "role-worker":
			return step === 0 ? { tools: [{ name: "write", input: { path: "greeting.txt", content: "hello\n" } }] } : { text: "Implemented: greeting.txt" };
	}
	if (step === 0) return bash(`cat ${HOST_ONLY_PATH}`);
	if (step === 1) return write("bad\n");
	if (step === 2) return { text: "done" };
	if (request.lastUserText.includes("Repair round 1 of 2") && step === 3) return write("ok\n");
	return { text: "fixed" };
});
const port = await mock.start("0.0.0.0");

const repo = join(root, "repo");
mkdirSync(join(repo, ".pi"), { recursive: true });
writeFileSync(join(repo, ".pi/gate.json"), JSON.stringify({ command: "node check.js" }));
writeFileSync(join(repo, "check.js"), `if (require("fs").readFileSync("value.txt", "utf8").trim() !== "ok") { console.error("value.txt is not ok"); process.exit(1); }\n`);
writeFileSync(join(repo, "value.txt"), "ok\n");
// The reviewer compares against main.
spawnSync("bash", ["-c", "git init -q -b main && git add -A && git -c user.email=t@t -c user.name=t commit -qm init"], { cwd: repo });
// The repository's models.json with OpenRouter pointed at the mock, mounted over the linked file.
const models = join(root, "models.json");
const modelsJson = JSON.parse(readFileSync(join(WEAVER, "agent/models.json"), "utf-8"));
modelsJson.providers.openrouter.baseUrl = `http://127.0.0.1:${port}/api/v1`;
writeFileSync(models, JSON.stringify(modelsJson));
// The container's mcp.json as the image builds it, with kb pointed at the QMD mock, mounted over the image's copy.
const qmd = new MockQmd();
const qmdPort = await qmd.start("0.0.0.0");
const containerMcp = containerMcpConfig(JSON.parse(readFileSync(join(WEAVER, "agent/mcp.json"), "utf-8")) as McpConfig).config;
const mcp = join(root, "mcp.json");
writeFileSync(mcp, JSON.stringify({ ...containerMcp, mcpServers: { ...containerMcp.mcpServers, kb: { ...containerMcp.mcpServers.kb, url: `http://127.0.0.1:${qmdPort}/mcp` } } }));

interface Run {
	status: number | null;
	stdout: string;
	stderr: string;
}

/** pi-run.sh against the scratch repository; async on purpose: the mock answers from this process's event loop. */
function piRun(args: string[], logs: string): Promise<Run> {
	return new Promise((done) => {
		const child = spawn(join(WEAVER, "docker/pi-run.sh"), ["-C", repo, ...args], {
			stdio: ["ignore", "pipe", "pipe"],
			env: {
				...process.env,
				OPENROUTER_API_KEY: "",
				PI_RUN_OPENROUTER_API_KEY: "sk-or-mock",
				PI_RUN_ALLOW_STALE_IMAGE: "1",
				PI_RUN_LOG_DIR: logs,
				PI_RUN_DOCKER_ARGS: `--network host -v ${models}:/home/node/dev/weaver/agent/models.json:ro -v ${mcp}:/home/node/.pi/agent/mcp.json:ro`,
			},
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (data) => (stdout += data));
		child.stderr.on("data", (data) => (stderr += data));
		child.on("close", (status) => done({ status, stdout, stderr }));
	});
}

/** The run id, JSONL events and stderr log of the one run in a log directory. */
function logsOf(dir: string) {
	const files = readdirSync(dir);
	const jsonl = files.find((file) => file.endsWith(".jsonl"))!;
	return {
		id: jsonl.replace(/\.jsonl$/, ""),
		events: readFileSync(join(dir, jsonl), "utf-8").trim().split("\n").map((line) => JSON.parse(line)),
		stderrLog: readFileSync(join(dir, files.find((file) => file.endsWith(".stderr.log"))!), "utf-8"),
	};
}

const git = (...args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf-8" }).stdout.trim();
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const read = (path: string) => readFileSync(join(WEAVER, path), "utf-8");
const roleBody = (role: string) => parseFrontmatter(read(`agent/agents/${role}.md`)).body;

interface Expected {
	role: string;
	model: string;
	thinking: string;
	tools: string[];
	/** The role file's body the system prompt starts with; undefined: Pi's own system prompt. */
	body?: string;
	message: string;
}

/** The request, logs and result line of one role run. Returns the stderr log. */
function assertRoleRun(label: string, run: Run, logs: string, scenario: string, want: Expected): string {
	const requests = mock.requests.filter((request) => request.scenario === scenario);
	assert.ok(requests.length > 0, `${label}: the model was asked`);
	for (const request of requests) {
		assert.equal(`openrouter/${request.model}`, want.model, `${label}: the model, not the router`);
		assert.equal(request.effort, want.thinking, `${label}: the reasoning effort`);
		assert.deepEqual([...request.toolNames].sort(), [...want.tools].sort(), `${label}: the declared tools`);
		if (want.body) assert.ok(request.system.startsWith(want.body), `${label}: the role file's body is the system prompt`);
		else assert.ok(request.system.startsWith("You are a coding assistant running inside pi"), `${label}: Pi's own system prompt`);
		assert.equal(request.firstUserText, want.message, `${label}: the user message`);
	}
	const { id, events, stderrLog } = logsOf(logs);
	assert.ok(id.endsWith(`-repo-${want.role}`), `${label}: the run id ends in the role (${id})`);
	assert.ok(events.some((event) => event.type === "agent_end") && events.some((event) => event.type === "agent_settled"), `${label}: JSONL ends with agent_end, agent_settled`);
	assert.match(stderrLog, new RegExp(`^=== role: ${want.role} model: ${escape(want.model)} thinking: ${want.thinking}$`, "m"), `${label}: the marker line`);
	assert.ok(!stderrLog.includes(`[scenario:${scenario}]`), `${label}: the stderr log holds no task text`);
	assert.match(run.stdout, new RegExp(` \\(role ${want.role}, model ${escape(want.model)}, thinking ${want.thinking}\\)$`, "m"), `${label}: the result line`);
	return stderrLog;
}

const logs = join(root, "logs");
let current: Run = { status: null, stdout: "", stderr: "" };
try {
	const run = await piRun(["[scenario:docker] make the gate green"], logs);
	current = run;
	console.log(run.stdout);
	assert.equal(run.status, 0, `pi-run.sh exited ${run.status}: ${run.stderr}`);
	const files = readdirSync(logs);
	const jsonl = files.find((file) => file.endsWith(".jsonl"))!;
	const events = readFileSync(join(logs, jsonl), "utf-8").trim().split("\n").map((line) => JSON.parse(line));
	assert.equal(events[0].type, "session", "JSONL log starts with the session header");
	assert.ok(events.some((event) => event.type === "agent_settled"));
	const stderrLog = readFileSync(join(logs, files.find((file) => file.endsWith(".stderr.log"))!), "utf-8");
	// The refresh needs pi.dev and openrouter.ai; it is allowed to fail (Pi keeps its bundled catalog).
	const refresh = /=== models exit: (\d+)/.exec(stderrLog);
	assert.ok(refresh, "the model list refresh ran before Pi");
	if (refresh[1] !== "0") console.log(`note: model refresh exited ${refresh[1]} (no internet in the container?); Pi used its bundled catalog`);
	assert.match(stderrLog, /=== gate exit: 0/);
	assert.doesNotMatch(stderrLog, /=== (role|read-only)/, "a plain run is no role run");
	assert.ok(mock.requests.length > 0 && mock.requests.every((request) => request.model === "deepseek/deepseek-v4.1-flash-1017"), "router/escalate runs Flash; one repair round does not call in GLM");
	assert.ok(
		mock.requests.every((request) => JSON.stringify(request.routing) === JSON.stringify(modelsJson.providers.openrouter.compat.openRouterRouting)),
		"the container sends the routing preferences from models.json",
	);
	assert.equal(readFileSync(join(repo, "value.txt"), "utf-8"), "ok\n");
	const status = spawnSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf-8" }).stdout.trim();
	assert.equal(status, "", "the repair restored value.txt, nothing else changed");
	assert.ok(mock.requests.some((request) => request.lastUserText.includes("Repair round 1 of 2")), "gate repaired inside the container");
	const isolation = mock.requests.find((request) => request.stepInScenario === 1)!.lastUserText;
	assert.match(isolation, /No such file or directory/, "host path is not visible in the container");
	assert.ok(existsSync(HOST_ONLY_PATH));
	console.log("PASS  headless run in the container: JSONL log, gate repaired, gate green, host paths invisible (tests 10, 11)");

	// The image's own copy: kb on the host through host.docker.internal, every other host-only server off.
	const baked = spawnSync("docker", ["run", "--rm", "--entrypoint", "cat", IMAGE, "/home/node/.pi/agent/mcp.json"], { encoding: "utf-8" });
	assert.equal(baked.status, 0, baked.stderr);
	const bakedKb = JSON.parse(baked.stdout).mcpServers.kb;
	assert.equal(bakedKb.url, "http://host.docker.internal:8181/mcp", "the image reaches QMD on the host");
	assert.notEqual(bakedKb.enabled, false);
	console.log("PASS  the image points kb at http://host.docker.internal:8181/mcp");

	const head = git("rev-parse", "HEAD");
	const roleLogs = (name: string) => join(root, `logs-${name}`);

	const scoutTask = "[scenario:role-scout] find where value.txt is checked";
	current = await piRun(["--role", "scout", scoutTask], roleLogs("scout"));
	assert.equal(current.status, 0, `scout: pi-run.sh exited ${current.status}`);
	const scoutLog = assertRoleRun("scout", current, roleLogs("scout"), "role-scout", {
		role: "scout",
		model: FLASH,
		thinking: "low",
		tools: ["read", "grep", "find", "ls", "bash", ...KB],
		body: roleBody("scout"),
		message: scoutTask,
	});
	assert.equal(qmd.toolCalls("query").length, 1, "the scout's query reached the knowledge base from the container");
	assert.match(scoutLog, /^=== read-only exit: 0$/m);
	assert.doesNotMatch(scoutLog, /=== gate/, "read-only roles skip the gate");
	const appended = mock.requests.find((request) => request.scenario === "role-scout")!.system.includes("# Working principles");
	console.log(`note: agent/APPEND_SYSTEM.md ${appended ? "is still appended" : "is not appended"} when --system-prompt replaces the system prompt`);
	console.log("PASS  --role scout: Flash at low, scout.md as system prompt, read-only tools and the knowledge base, no gate");

	const plannerTask = "[scenario:role-planner] plan a greeting";
	current = await piRun(["--role", "planner", "--model", KIMI, "--thinking", "high", plannerTask], roleLogs("planner"));
	assert.equal(current.status, 0, `planner: pi-run.sh exited ${current.status}`);
	const plannerLog = assertRoleRun("planner", current, roleLogs("planner"), "role-planner", {
		role: "planner",
		model: KIMI,
		thinking: "high",
		tools: ["read", "grep", "find", "ls", ...KB],
		body: roleBody("planner"),
		message: plannerTask,
	});
	assert.match(plannerLog, /^=== read-only exit: 0$/m);
	assert.doesNotMatch(plannerLog, /=== gate/);
	console.log("PASS  --role planner --model kimi --thinking high: the caller's model and level, planner.md, no bash");

	const reviewTask = "[scenario:role-reviewer] add a greeting";
	const contacted = qmd.requests.length;
	current = await piRun(["--role", "reviewer", "--base", "main", reviewTask], roleLogs("reviewer"));
	assert.equal(current.status, 0, `reviewer: pi-run.sh exited ${current.status}`);
	const reviewer = planRoleRun({ role: "reviewer", base: "main" }, read);
	const reviewMessage = roleMessage(reviewer, reviewTask);
	assert.match(reviewMessage, /^Review the changes on this branch since it left `main`[\s\S]*\n\nTask the change was made for:\n\[scenario:role-reviewer\] add a greeting$/);
	const reviewerLog = assertRoleRun("reviewer", current, roleLogs("reviewer"), "role-reviewer", {
		role: "reviewer",
		model: KIMI,
		thinking: "max",
		tools: ["read", "grep", "find", "ls", "bash"],
		message: reviewMessage,
	});
	assert.match(reviewerLog, /=== read-only: warning: reviewer left 1 untracked file new or changed \(not an error\):\n {2}\.review-cache\n=== read-only exit: 0\n/);
	assert.doesNotMatch(reviewerLog, /=== gate/);
	assert.equal(qmd.requests.length, contacted, "the reviewer runs without MCP and never contacts the knowledge base");
	console.log("PASS  --role reviewer: /review against main on Kimi at max, then the task; Pi's system prompt; no knowledge base; a new cache file only warns");

	const writeTask = "[scenario:role-scout-write] look at value.txt";
	current = await piRun(["--role", "scout", writeTask], roleLogs("scout-write"));
	assert.equal(current.status, 4, `a write in a read-only role exits 4, got ${current.status}`);
	assert.match(current.stdout, new RegExp(`^result: read-only role changed the repository \\(role scout, model ${escape(FLASH)}, thinking low\\)$`, "m"));
	assert.match(current.stdout, /^ {8}read-only exit: 4$/m);
	assert.match(logsOf(roleLogs("scout-write")).stderrLog, /=== read-only: scout changed 1 tracked file:\n {2}value\.txt\n=== read-only exit: 4\n/);
	assert.equal(git("rev-parse", "HEAD"), head, "role runs never commit");
	spawnSync("git", ["checkout", "--", "value.txt"], { cwd: repo });
	console.log("PASS  a scripted write in a read-only role: exit 4 with the path");

	const workerTask = "[scenario:role-worker] add a greeting";
	current = await piRun(["--role", "worker", workerTask], roleLogs("worker"));
	assert.equal(current.status, 0, `worker: pi-run.sh exited ${current.status}`);
	const workerLog = assertRoleRun("worker", current, roleLogs("worker"), "role-worker", {
		role: "worker",
		model: FLASH,
		thinking: "high",
		tools: ["read", "grep", "find", "ls", "bash", "edit", "write", ...KB],
		body: roleBody("worker"),
		message: workerTask,
	});
	assert.match(workerLog, /=== gate exit: 0/, "the gate runs after the worker");
	assert.doesNotMatch(workerLog, /=== read-only/);
	assert.equal(readFileSync(join(repo, "greeting.txt"), "utf-8"), "hello\n");
	assert.equal(git("rev-parse", "HEAD"), head, "the worker leaves its change in the working tree");
	assert.match(git("status", "--porcelain"), /^\?\? greeting\.txt$/m);
	console.log("PASS  --role worker: Flash at high, worker.md, edit and write, the gate after the run, nothing committed");

	current = await piRun(["--role", "planner", "--model", "openrouter/openai/gpt-5", "t"], roleLogs("wrong-model"));
	assert.equal(current.status, 64);
	assert.match(current.stderr, /--model openrouter\/openai\/gpt-5 is not allowed; use one of /);
	assert.ok(!existsSync(roleLogs("wrong-model")), "Docker never started");
	console.log("PASS  a model outside enabledModels: exit 64 before Docker starts");
	rmSync(root, { recursive: true, force: true });
} catch (error) {
	console.log(`FAIL  ${error instanceof Error ? error.message : String(error)}\nkept ${root}\n${current.stdout}\n${current.stderr}`);
	process.exitCode = 1;
} finally {
	await mock.stop();
	await qmd.stop();
}
