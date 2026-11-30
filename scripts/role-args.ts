/**
 * The command line of extensions/lib/role-run.ts, for docker/pi-run.sh on the host and
 * docker/task.sh in the container. The call comes from the environment: PI_RUN_ROLE,
 * PI_RUN_MODEL, PI_RUN_THINKING and PI_RUN_BASE (unset or empty: the role's default).
 *
 *   node scripts/role-args.ts check            one line: <model> <thinking> <read-only|writer> [<base>]
 *   node scripts/role-args.ts args <task>      Pi's arguments, each followed by a NUL byte
 *   node scripts/role-args.ts snapshot <file>  writes HEAD and the dirty paths of the repository
 *                                              in the current directory to <file>
 *   node scripts/role-args.ts compare <file>   the read-only check against that snapshot: its
 *                                              lines on stderr, exit 4 for a moved HEAD or a
 *                                              changed tracked file, else 0
 *
 * A wrong call prints the reason to stderr and exits 64. Only `args` prints the task and the
 * prompts, on stdout for task.sh; the read-only check prints counts and paths.
 */

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	piArgs,
	planRoleRun,
	type RepoState,
	readOnlyReport,
	readOnlyVerdict,
	type RoleOptions,
	type RoleRun,
	RoleRunError,
} from "../extensions/lib/role-run.ts";
import { takeSnapshot } from "../extensions/lib/worktree.ts";

const WEAVER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const USAGE = "usage: node scripts/role-args.ts check | args <task> | snapshot <file> | compare <file>";

export function optionsFromEnv(env: NodeJS.ProcessEnv): RoleOptions {
	const value = (name: string) => env[name] || undefined;
	return { role: env.PI_RUN_ROLE ?? "", model: value("PI_RUN_MODEL"), thinking: value("PI_RUN_THINKING"), base: value("PI_RUN_BASE") };
}

/** The checked call as one line for bash's `read`: model, thinking, access, and the base for the reviewer. */
export function checkLine(run: RoleRun): string {
	return [run.model, run.thinking, run.readOnly ? "read-only" : "writer", ...(run.base ? [run.base] : [])].join(" ");
}

/** HEAD and the dirty paths of the repository at `cwd`; undefined outside a git work tree. */
function repoState(cwd: string): RepoState | undefined {
	const worktree = takeSnapshot(cwd);
	if (!worktree) return undefined;
	const head = spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], { cwd, encoding: "utf-8" });
	return { head: head.status === 0 ? head.stdout.trim() : undefined, worktree };
}

function writeState(file: string, state: RepoState | undefined) {
	writeFileSync(file, JSON.stringify(state ? { head: state.head ?? null, worktree: [...state.worktree] } : null));
}

function readState(file: string): RepoState | undefined {
	const raw = JSON.parse(readFileSync(file, "utf-8")) as { head: string | null; worktree: [string, string][] } | null;
	return raw ? { head: raw.head ?? undefined, worktree: new Map(raw.worktree) } : undefined;
}

export function main(argv: string[], env: NodeJS.ProcessEnv, cwd: string): number {
	const [command, operand] = argv;
	const needsOperand = command === "args" || command === "snapshot" || command === "compare";
	if (!(command === "check" || needsOperand) || (needsOperand && !operand)) {
		process.stderr.write(`${USAGE}\n`);
		return 64;
	}
	let run: RoleRun;
	try {
		run = planRoleRun(optionsFromEnv(env), (path) => readFileSync(join(WEAVER, path), "utf-8"));
	} catch (error) {
		if (!(error instanceof RoleRunError)) throw error;
		process.stderr.write(`error: ${error.message}\n`);
		return 64;
	}
	switch (command) {
		case "check":
			process.stdout.write(`${checkLine(run)}\n`);
			return 0;
		case "args":
			process.stdout.write(piArgs(run, operand).map((arg) => `${arg}\0`).join(""));
			return 0;
		case "snapshot":
			writeState(operand, repoState(cwd));
			return 0;
		default: {
			const before = readState(operand);
			const after = repoState(cwd);
			if (!before || !after) {
				process.stderr.write("=== read-only: warning: not a git repository, the read-only check did not run\n=== read-only exit: 0\n");
				return 0;
			}
			const report = readOnlyReport(run.role, readOnlyVerdict(before, after));
			process.stderr.write(`${report.lines.join("\n")}\n`);
			return report.status;
		}
	}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = main(process.argv.slice(2), process.env, process.cwd());
}
