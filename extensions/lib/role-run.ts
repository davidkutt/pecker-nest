/**
 * Role runs: one headless Pi run for one role with the model and thinking level the caller picks,
 * for a caller outside Pi (docker/pi-run.sh --role). docker/pi-run.sh checks the call on the host
 * and docker/task.sh builds Pi's arguments in the container, both through scripts/role-args.ts,
 * so these rules live only here.
 *
 * - scout, planner and worker come from agent/agents/<role>.md: the body replaces Pi's system
 *   prompt (the files use `systemPromptMode: replace`), `tools` without the tools that exist only
 *   inside pi-subagents' runs, `model` and `thinking` as defaults, `--no-skills` unless
 *   `inheritSkills: true`, `--no-context-files` only for `inheritProjectContext: false`.
 * - reviewer is the review before every pull request (loop step 4 in docs/HOW-TO-USE.md):
 *   prompts/review.md expanded with the base ref, then the caller's task; Pi's own system prompt;
 *   read, grep, find, ls and bash; Kimi K3.1 Pro at max unless the caller picks otherwise.
 * - scout, planner and worker also get the knowledge base (KB_TOOLS), here and not in their role
 *   files, so interactive subagents still start while QMD is down. The reviewer runs with
 *   `--no-mcp`: it judges the diff against the task, and Pi connects no server for it.
 * - Models come only from `enabledModels` in agent/settings.json, never the router's virtual
 *   model: a role run names its model.
 * - scout, planner and reviewer are read-only. They never get edit or write, and task.sh compares
 *   HEAD and the tracked files before and after the run (readOnlyVerdict): a change means exit 4,
 *   new untracked files (caches of the check command) only a warning.
 *
 * Role runs never commit or push; the worker leaves its changes in the working tree.
 */

import { changedPaths, type WorktreeSnapshot } from "./worktree.ts";

export const ROLES = ["scout", "planner", "worker", "reviewer"] as const;
export type Role = (typeof ROLES)[number];
export const READ_ONLY_ROLES: readonly Role[] = ["scout", "planner", "reviewer"];

/** Pi's thinking levels (`pi --thinking`). */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/** Roles whose runs get the knowledge base; the reviewer judges the diff against the task. */
export const KB_ROLES: readonly Role[] = ["scout", "planner", "worker"];
/**
 * The knowledge base in a role run (docs/research/qmd-kb.md). Naming an MCP tool in `--tools` limits
 * the run's MCP tools to the named ones, and Pi declares a named tool only when its exposure is
 * `direct`: `query` is, `get` is `deferred` (agent/mcp.json), so the run also lists `tool_search`,
 * which can load only what the list names. While QMD is down the run goes on without them (Q3);
 * a pi-subagents run with an `mcp:kb` tool would not start at all (granary-kb-auth.md, P5).
 */
export const KB_TOOLS = ["mcp__kb__query", "mcp__kb__get", "tool_search"];

/** Tools pi-subagents adds inside subagent runs only; a plain Pi run does not have them. */
export const SUBAGENT_ONLY_TOOLS = ["watchdog_diff", "contact_supervisor"];
const WRITE_TOOLS = ["edit", "write"];

/** The review before every pull request runs on Kimi K3.1 Pro (docs/HOW-TO-USE.md, loop step 4). */
export const REVIEWER_DEFAULTS = {
	model: "openrouter/moonshotai/kimi-k3.1-pro",
	thinking: "max" as ThinkingLevel,
	tools: ["read", "grep", "find", "ls", "bash"],
	base: "main",
};
/** The heading between the review prompt and the caller's task. */
export const TASK_HEADING = "Task the change was made for:";
/** Pi's session directory in the container (the weaver-sessions volume). */
export const SESSION_DIR = "/sessions";
/** The provider of the router's virtual models (extensions/router.ts). */
const VIRTUAL_PROVIDER = "router";

/** A wrong call or a role file that breaks the role's contract. */
export class RoleRunError extends Error {}

export function isRole(value: string): value is Role {
	return (ROLES as readonly string[]).includes(value);
}

export function isThinkingLevel(value: string): value is ThinkingLevel {
	return (THINKING_LEVELS as readonly string[]).includes(value);
}

/** The file a role is built from, relative to the weaver checkout. */
export function roleSource(role: Role): string {
	return role === "reviewer" ? "prompts/review.md" : `agent/agents/${role}.md`;
}

/**
 * The `key: value` lines of a frontmatter block and the trimmed body after it, split the way Pi
 * splits prompt templates. No YAML: the role files and prompts use plain lines only.
 */
export function parseFrontmatter(markdown: string): { fields: Record<string, string>; body: string } {
	const text = markdown.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
	const end = text.startsWith("---") ? text.indexOf("\n---", 3) : -1;
	if (end < 0) return { fields: {}, body: text.trim() };
	const fields: Record<string, string> = {};
	for (const line of text.slice(4, end).split("\n")) {
		const match = /^([\w-]+):\s*(.*)$/.exec(line);
		if (!match) continue;
		const value = match[2].trim();
		const quoted = value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0];
		fields[match[1]] = quoted ? value.slice(1, -1) : value;
	}
	return { fields, body: text.slice(end + 4).trim() };
}

/** `enabledModels` from agent/settings.json without the router's virtual models. */
export function allowedModels(settings: unknown): string[] {
	const models = (settings as { enabledModels?: unknown } | null)?.enabledModels;
	if (!Array.isArray(models)) return [];
	return models.filter((model): model is string => typeof model === "string" && !model.startsWith(`${VIRTUAL_PROVIDER}/`));
}

/**
 * A ref name for `--base`. It ends up in the review prompt, inside the git commands the model
 * runs, so it takes a narrower set than `git check-ref-format --allow-onelevel`: letters, digits,
 * `.`, `_`, `/` and `-`, not starting with `-`, and none of the forms git refuses.
 */
export function isValidBaseRef(ref: string): boolean {
	if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref)) return false;
	if (ref.includes("..") || ref.includes("//") || ref.endsWith("/") || ref.endsWith(".")) return false;
	return ref.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock"));
}

/**
 * A prompt template body with its arguments substituted, as Pi does when you type `/name args`:
 * `$1`, `${1:-default}`, `$@`, `$ARGUMENTS`, `${@:-default}`, `${@:N}`, `${@:N:L}`. Values are not
 * substituted again.
 */
export function expandTemplate(body: string, args: string[]): string {
	const all = args.join(" ");
	return body.replace(
		/\$\{(\d+|ARGUMENTS|@):-([^}]*)\}|\$\{@:(\d+)(?::(\d+))?\}|\$(ARGUMENTS|@|\d+)/g,
		(_match, defaultTarget?: string, defaultValue?: string, sliceStart?: string, sliceLength?: string, simple?: string) => {
			if (defaultTarget) {
				const value = defaultTarget === "@" || defaultTarget === "ARGUMENTS" ? all : args[Number(defaultTarget) - 1];
				return value ? value : (defaultValue ?? "");
			}
			if (sliceStart) {
				const start = Math.max(Number(sliceStart) - 1, 0);
				return (sliceLength ? args.slice(start, start + Number(sliceLength)) : args.slice(start)).join(" ");
			}
			if (simple === "ARGUMENTS" || simple === "@") return all;
			return args[Number(simple) - 1] ?? "";
		},
	);
}

/** The call as the caller made it; an absent option takes the role's default. */
export interface RoleOptions {
	role: string;
	model?: string;
	thinking?: string;
	base?: string;
}

/** A checked call with every default filled in. */
export interface RoleRun {
	role: Role;
	model: string;
	thinking: ThinkingLevel;
	/** The ref the review compares against; reviewer only. */
	base?: string;
	readOnly: boolean;
	tools: string[];
	/** Whether the run gets KB_TOOLS; without them Pi runs with `--no-mcp`. */
	knowledgeBase: boolean;
	/** The role file's body, which replaces Pi's system prompt; undefined keeps Pi's (reviewer). */
	systemPrompt?: string;
	/** prompts/review.md expanded with the base ref; reviewer only. */
	reviewPrompt?: string;
	skills: boolean;
	contextFiles: boolean;
}

/**
 * Checks a call and fills in the defaults. `read` returns a file of the weaver checkout by its
 * relative path (agent/settings.json and roleSource(role)). Throws RoleRunError with the message
 * for the caller.
 */
export function planRoleRun(options: RoleOptions, read: (path: string) => string): RoleRun {
	const { role } = options;
	if (!isRole(role)) throw new RoleRunError(`--role must be one of ${ROLES.join(", ")} (got ${JSON.stringify(role)})`);
	if (options.base !== undefined && role !== "reviewer") throw new RoleRunError("--base only works with --role reviewer");
	const readOnly = READ_ONLY_ROLES.includes(role);
	const source = roleSource(role);
	const allowed = allowedModels(JSON.parse(read("agent/settings.json")));
	const { fields, body } = parseFrontmatter(read(source));

	let defaults: { model?: string; thinking?: string };
	let tools: string[];
	let base: string | undefined;
	let systemPrompt: string | undefined;
	let reviewPrompt: string | undefined;
	if (role === "reviewer") {
		base = options.base ?? REVIEWER_DEFAULTS.base;
		if (!isValidBaseRef(base)) {
			throw new RoleRunError(`--base ${base} is not a valid ref name (letters, digits, . _ / -; as git check-ref-format allows)`);
		}
		defaults = REVIEWER_DEFAULTS;
		tools = REVIEWER_DEFAULTS.tools;
		reviewPrompt = expandTemplate(body, [base]);
	} else {
		if (fields.systemPromptMode !== "replace") throw new RoleRunError(`${source}: systemPromptMode must be replace for a role run`);
		if (!body) throw new RoleRunError(`${source} has no system prompt`);
		if (!fields.model) throw new RoleRunError(`${source} has no model`);
		defaults = fields;
		systemPrompt = body;
		tools = (fields.tools ?? "")
			.split(",")
			.map((tool) => tool.trim())
			.filter((tool) => tool && !SUBAGENT_ONLY_TOOLS.includes(tool));
		if (tools.length === 0) throw new RoleRunError(`${source} lists no tools a plain Pi run has`);
		const writes = tools.filter((tool) => WRITE_TOOLS.includes(tool));
		if (readOnly && writes.length > 0) throw new RoleRunError(`${source}: ${role} is read-only but lists ${writes.join(", ")}`);
	}
	const knowledgeBase = KB_ROLES.includes(role);
	if (knowledgeBase) tools = [...tools, ...KB_TOOLS.filter((tool) => !tools.includes(tool))];

	// A default that breaks the rules names the role file it came from.
	const model = options.model ?? defaults.model ?? "";
	if (!allowed.includes(model)) {
		const origin = options.model !== undefined ? "--model" : `${source}: model`;
		throw new RoleRunError(`${origin} ${model} is not allowed; use one of ${allowed.join(", ")} (enabledModels in agent/settings.json)`);
	}
	const thinking = options.thinking ?? defaults.thinking ?? "";
	if (!isThinkingLevel(thinking)) {
		const origin = options.thinking !== undefined ? "--thinking" : `${source}: thinking`;
		throw new RoleRunError(`${origin} must be one of ${THINKING_LEVELS.join(", ")} (got ${JSON.stringify(thinking)})`);
	}

	return {
		role,
		model,
		thinking,
		...(base !== undefined ? { base } : {}),
		readOnly,
		tools,
		knowledgeBase,
		...(systemPrompt !== undefined ? { systemPrompt } : {}),
		...(reviewPrompt !== undefined ? { reviewPrompt } : {}),
		skills: role === "reviewer" || fields.inheritSkills === "true",
		contextFiles: role === "reviewer" || fields.inheritProjectContext !== "false",
	};
}

/** The user message: the task, or for the reviewer the review prompt followed by the task. */
export function roleMessage(run: RoleRun, task: string): string {
	return run.reviewPrompt === undefined ? task : `${run.reviewPrompt}\n\n${TASK_HEADING}\n${task}`;
}

/** Pi's complete argument list for a role run in the container. */
export function piArgs(run: RoleRun, task: string): string[] {
	const args = ["--mode", "json", "--approve", "--session-dir", SESSION_DIR, "--model", run.model, "--thinking", run.thinking, "--tools", run.tools.join(",")];
	if (!run.knowledgeBase) args.push("--no-mcp");
	if (run.systemPrompt !== undefined) args.push("--system-prompt", run.systemPrompt);
	if (!run.skills) args.push("--no-skills");
	if (!run.contextFiles) args.push("--no-context-files");
	// `--` keeps a task that starts with `-` from being read as an option.
	args.push("--", roleMessage(run, task));
	return args;
}

/** HEAD (undefined before the first commit) and the dirty paths of a repository. */
export interface RepoState {
	head: string | undefined;
	worktree: WorktreeSnapshot;
}

export interface ReadOnlyVerdict {
	headMoved?: { from: string | undefined; to: string | undefined };
	/** Tracked paths whose state changed: edited, staged, deleted, restored. */
	tracked: string[];
	/** Untracked paths that appeared, changed or went away. */
	untracked: string[];
}

/** What a read-only role changed between two states (worktree values: `<status code>:<fingerprint>`). */
export function readOnlyVerdict(before: RepoState, after: RepoState): ReadOnlyVerdict {
	const verdict: ReadOnlyVerdict = { tracked: [], untracked: [] };
	if (before.head !== after.head) verdict.headMoved = { from: before.head, to: after.head };
	for (const path of changedPaths(before.worktree, after.worktree)) {
		const code = (after.worktree.get(path) ?? before.worktree.get(path) ?? "").slice(0, 2);
		(code === "??" ? verdict.untracked : verdict.tracked).push(path);
	}
	return verdict;
}

const MAX_LISTED_PATHS = 50;

function listed(paths: string[]): string[] {
	const lines = paths.slice(0, MAX_LISTED_PATHS).map((path) => `  ${path}`);
	if (paths.length > MAX_LISTED_PATHS) lines.push(`  … and ${paths.length - MAX_LISTED_PATHS} more`);
	return lines;
}

const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const short = (commit: string | undefined) => (commit ? commit.slice(0, 7) : "(no commit)");

/** The stderr lines and exit status of the read-only check: 4 for a moved HEAD or a changed tracked file. */
export function readOnlyReport(role: Role, verdict: ReadOnlyVerdict): { status: 0 | 4; lines: string[] } {
	const lines: string[] = [];
	if (verdict.headMoved) lines.push(`=== read-only: ${role} moved HEAD from ${short(verdict.headMoved.from)} to ${short(verdict.headMoved.to)}`);
	if (verdict.tracked.length > 0) {
		lines.push(`=== read-only: ${role} changed ${counted(verdict.tracked.length, "tracked file")}:`, ...listed(verdict.tracked));
	}
	if (verdict.untracked.length > 0) {
		lines.push(`=== read-only: warning: ${role} left ${counted(verdict.untracked.length, "untracked file")} new or changed (not an error):`, ...listed(verdict.untracked));
	}
	const status = verdict.headMoved || verdict.tracked.length > 0 ? 4 : 0;
	lines.push(`=== read-only exit: ${status}`);
	return { status, lines };
}
