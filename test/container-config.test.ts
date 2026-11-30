import assert from "node:assert/strict";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";
import {
	CONTAINER_HOST_SERVERS,
	containerMcpConfig,
	containerUrl,
	isHostLocal,
	type McpConfig,
	parseAgent,
	toolOverrides,
	writeContainerConfig,
} from "../scripts/container-config.ts";

const WEAVER = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const dirs: string[] = [];
after(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("isHostLocal", () => {
	it("treats stdio servers and localhost URLs as host-only", () => {
		assert.ok(isHostLocal({ command: "uvx", args: ["kb-server"] }));
		assert.ok(isHostLocal({ url: "http://localhost:8765/mcp" }));
		assert.ok(isHostLocal({ url: "http://127.0.0.1:8765/mcp" }));
		assert.ok(!isHostLocal({ url: "https://kb.example.com/mcp" }));
	});
});

describe("containerUrl", () => {
	it("points a localhost URL at host.docker.internal and keeps port and path", () => {
		assert.equal(containerUrl("http://localhost:8181/mcp"), "http://host.docker.internal:8181/mcp");
		assert.equal(containerUrl("http://127.0.0.1:8181/mcp?x=1"), "http://host.docker.internal:8181/mcp?x=1");
		assert.equal(containerUrl("http://[::1]:8181/mcp"), "http://host.docker.internal:8181/mcp");
	});

	it("leaves every other URL alone", () => {
		assert.equal(containerUrl("https://kb.example.com/mcp"), undefined);
		assert.equal(containerUrl("not a url"), undefined);
	});
});

describe("containerMcpConfig", () => {
	it("reaches the knowledge base on the host, switches off every other host-only server, keeps remote servers", () => {
		const { config, disabled, reached } = containerMcpConfig({
			mcpServers: {
				kb: { url: "http://localhost:8181/mcp", description: "Notizen", exposure: "deferred" },
				notes: { url: "http://127.0.0.1:9000/mcp" },
				tools: { command: "tools-server", description: "Projektwissen" },
				docs: { url: "https://docs.example.com/mcp" },
				old: { command: "x", enabled: false },
			},
		});
		assert.deepEqual(reached, ["kb"]);
		assert.deepEqual(disabled, ["notes", "tools"]);
		assert.deepEqual(config.mcpServers.kb, { url: "http://host.docker.internal:8181/mcp", description: "Notizen", exposure: "deferred" });
		assert.deepEqual(config.mcpServers.notes, { url: "http://127.0.0.1:9000/mcp", enabled: false });
		assert.deepEqual(config.mcpServers.tools, { command: "tools-server", description: "Projektwissen", enabled: false });
		assert.deepEqual(config.mcpServers.docs, { url: "https://docs.example.com/mcp" }, "a remote server is untouched");
		assert.deepEqual(config.mcpServers.old, { command: "x", enabled: false });
	});

	it("allows only kb, and only as an HTTP server", () => {
		assert.deepEqual(CONTAINER_HOST_SERVERS, ["kb"]);
		const stdio = containerMcpConfig({ mcpServers: { kb: { command: "qmd", args: ["mcp"] } } });
		assert.deepEqual(stdio.disabled, ["kb"], "a stdio process cannot be reached from the container");
		assert.equal(stdio.config.mcpServers.kb.enabled, false);
		const off = containerMcpConfig({ mcpServers: { kb: { url: "http://localhost:8181/mcp", enabled: false } } });
		assert.deepEqual([off.reached, off.disabled], [[], []], "a server switched off on the host stays off");
		assert.equal(off.config.mcpServers.kb.url, "http://localhost:8181/mcp");
		const remote = containerMcpConfig({ mcpServers: { kb: { url: "https://kb.example.com/mcp" } } });
		assert.deepEqual(remote.config.mcpServers.kb, { url: "https://kb.example.com/mcp" });
		assert.deepEqual(remote.reached, []);
	});
});

describe("parseAgent", () => {
	it("reads comma and block tool lists", () => {
		assert.deepEqual(parseAgent("---\nname: reviewer\ntools: read, grep, mcp:kb/search\n---\nbody"), {
			name: "reviewer",
			tools: ["read", "grep", "mcp:kb/search"],
		});
		assert.deepEqual(parseAgent("---\nname: planner\ntools:\n  - read\n  - mcp:kb\nthinking: max\n---\n"), {
			name: "planner",
			tools: ["read", "mcp:kb"],
		});
	});
});

describe("toolOverrides", () => {
	it("drops mcp tools of disabled servers only for agents that use them", () => {
		const agents = [
			{ name: "reviewer", tools: ["read", "mcp:kb/search", "mcp:docs/get"] },
			{ name: "worker", tools: ["read", "bash"] },
		];
		assert.deepEqual(toolOverrides(agents, ["kb"]), { reviewer: ["read", "mcp:docs/get"] });
		assert.deepEqual(toolOverrides(agents, []), {});
	});
});

describe("writeContainerConfig", () => {
	it("writes container copies of mcp.json and settings.json over the links", () => {
		const weaver = mkdtempSync(join(tmpdir(), "weaver-cc-"));
		const agentDir = mkdtempSync(join(tmpdir(), "weaver-cc-agent-"));
		dirs.push(weaver, agentDir);
		mkdirSync(join(weaver, "agent/agents"), { recursive: true });
		writeFileSync(
			join(weaver, "agent/mcp.json"),
			JSON.stringify({ mcpServers: { kb: { url: "http://localhost:8181/mcp" }, notes: { url: "http://localhost:9000/mcp" } } }),
		);
		writeFileSync(join(weaver, "agent/settings.json"), JSON.stringify({ subagents: { agentOverrides: { reviewer: { thinking: "high" } } } }));
		writeFileSync(join(weaver, "agent/agents/reviewer.md"), "---\nname: reviewer\ntools: read, mcp:notes/search, mcp:kb/query\n---\n");
		writeFileSync(join(weaver, "agent/agents/worker.md"), "---\nname: worker\ntools: read, bash\n---\n");
		symlinkSync(join(weaver, "agent/mcp.json"), join(agentDir, "mcp.json"));
		symlinkSync(join(weaver, "agent/settings.json"), join(agentDir, "settings.json"));

		const report = writeContainerConfig(weaver, agentDir);

		assert.deepEqual(report, [
			"mcp server kb: reaches the host at http://host.docker.internal:8181/mcp",
			"mcp server notes: disabled in the container (runs only on the host)",
			"agent reviewer: tools in the container: read, mcp:kb/query",
		]);
		for (const file of ["mcp.json", "settings.json"]) assert.ok(!lstatSync(join(agentDir, file)).isSymbolicLink());
		const mcp = JSON.parse(readFileSync(join(agentDir, "mcp.json"), "utf-8"));
		assert.deepEqual(mcp.mcpServers.kb, { url: "http://host.docker.internal:8181/mcp" });
		assert.equal(mcp.mcpServers.notes.enabled, false);
		assert.deepEqual(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8")).subagents.agentOverrides.reviewer, {
			thinking: "high",
			tools: ["read", "mcp:kb/query"],
		});
		// The repository files stay untouched.
		assert.equal(JSON.parse(readFileSync(join(weaver, "agent/mcp.json"), "utf-8")).mcpServers.kb.url, "http://localhost:8181/mcp");
		assert.equal(JSON.parse(readFileSync(join(weaver, "agent/mcp.json"), "utf-8")).mcpServers.notes.enabled, undefined);
	});

	it("keeps settings.json linked when no agent uses a disabled server", () => {
		const weaver = mkdtempSync(join(tmpdir(), "weaver-cc-"));
		const agentDir = mkdtempSync(join(tmpdir(), "weaver-cc-agent-"));
		dirs.push(weaver, agentDir);
		mkdirSync(join(weaver, "agent/agents"), { recursive: true });
		writeFileSync(join(weaver, "agent/mcp.json"), JSON.stringify({ mcpServers: {} }));
		writeFileSync(join(weaver, "agent/settings.json"), "{}");
		writeFileSync(join(weaver, "agent/agents/worker.md"), "---\nname: worker\ntools: read\n---\n");
		symlinkSync(join(weaver, "agent/settings.json"), join(agentDir, "settings.json"));

		assert.deepEqual(writeContainerConfig(weaver, agentDir), []);
		assert.ok(lstatSync(join(agentDir, "settings.json")).isSymbolicLink());
	});
});

describe("the repository's agent/mcp.json", () => {
	const text = readFileSync(join(WEAVER, "agent/mcp.json"), "utf-8");
	const real = JSON.parse(text) as McpConfig;
	const kb = real.mcpServers.kb as McpConfig["mcpServers"][string] & { exposure?: string; toolExposure?: Record<string, string>; oauth?: unknown };

	it("registers the knowledge base on QMD's HTTP endpoint, without OAuth (docs/tasks/qmd-kb.md)", () => {
		assert.deepEqual(Object.keys(real.mcpServers), ["kb"], "the server name stays kb");
		assert.equal(kb.url, "http://localhost:8181/mcp");
		assert.equal(kb.oauth, undefined, "QMD has no authentication");
		assert.notEqual(kb.enabled, false, "the host needs the server enabled");
		assert.match(String(kb.description), /QMD/);
		assert.match(String(kb.description), /read-only/);
	});

	it("declares query and status directly, loads get and multi_get through tool_search, hides metadata", () => {
		assert.equal(kb.exposure, "deferred");
		// status has no parameters and helps exactly when a search comes back empty (docs/research/qmd-kb.md, Q5).
		assert.deepEqual(kb.toolExposure, { query: "direct", status: "direct", metadata: "hidden" });
	});

	it("is reached from the container through host.docker.internal, with nothing else changed (decision of 30.11.2026)", () => {
		const { config, disabled, reached } = containerMcpConfig(real);
		assert.deepEqual(reached, ["kb"]);
		assert.deepEqual(disabled, []);
		assert.equal(config.mcpServers.kb.url, "http://host.docker.internal:8181/mcp");
		assert.notEqual(config.mcpServers.kb.enabled, false);
		assert.deepEqual({ ...config.mcpServers.kb, url: undefined }, { ...kb, url: undefined }, "nothing else changes");
	});

	it("holds no token, secret, machine-specific path or field Pi does not know", () => {
		const entry = kb as Record<string, unknown>;
		assert.equal(entry.headers, undefined, "an Authorization header would be a static token");
		assert.equal(entry.env, undefined);
		assert.deepEqual(Object.keys(entry).sort(), ["description", "exposure", "toolExposure", "url"]);
		assert.doesNotMatch(text, /\/Users\/|\/home\/|~\/|\$\{|"!|0\.0\.0\.0/, "a home path, an environment variable, a command value or a wildcard bind");
	});

	it("is used by no subagent: a subagent with an mcp:kb tool does not start while the server is down", () => {
		const agentsDir = join(WEAVER, "agent/agents");
		const agents = readdirSync(agentsDir)
			.filter((file) => file.endsWith(".md"))
			.map((file) => parseAgent(readFileSync(join(agentsDir, file), "utf-8")));
		assert.ok(agents.length >= 4);
		for (const { name, tools } of agents) {
			assert.ok(!(tools ?? []).some((tool) => tool.startsWith("mcp:")), `${name} lists an mcp: tool; see docs/research/granary-kb-auth.md, P5`);
		}
	});
});
