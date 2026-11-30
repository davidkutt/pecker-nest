/**
 * The command line of extensions/lib/role-run.ts, for docker/pi-run.sh on the host. The call
 * comes from the environment: PI_RUN_ROLE, PI_RUN_MODEL, PI_RUN_THINKING and PI_RUN_BASE (unset
 * or empty: the role's default).
 *
 *   node scripts/role-args.ts check   one line: <model> <thinking> <read-only|writer> [<base>]
 *
 * A wrong call prints the reason to stderr and exits 64.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { planRoleRun, type RoleOptions, type RoleRun, RoleRunError } from "../extensions/lib/role-run.ts";

const WEAVER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const USAGE = "usage: node scripts/role-args.ts check";

export function optionsFromEnv(env: NodeJS.ProcessEnv): RoleOptions {
	const value = (name: string) => env[name] || undefined;
	return { role: env.PI_RUN_ROLE ?? "", model: value("PI_RUN_MODEL"), thinking: value("PI_RUN_THINKING"), base: value("PI_RUN_BASE") };
}

/** The checked call as one line for bash's `read`: model, thinking, access, and the base for the reviewer. */
export function checkLine(run: RoleRun): string {
	return [run.model, run.thinking, run.readOnly ? "read-only" : "writer", ...(run.base ? [run.base] : [])].join(" ");
}

export function main(argv: string[], env: NodeJS.ProcessEnv): number {
	const [command] = argv;
	if (command !== "check") {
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
	process.stdout.write(`${checkLine(run)}\n`);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = main(process.argv.slice(2), process.env);
}
