/**
 * docker/pi-run.sh and scripts/build-image.sh without Docker: stub `docker` and `security`
 * programs on PATH record what the scripts hand them. Covers where the container key comes from
 * and that it never leaks, the stale-image check, role runs (options, the variables that reach
 * the container, run id, exit 4), and the labels the build sets.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, describe, it } from "node:test";

const WEAVER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PI_RUN = join(WEAVER, "docker/pi-run.sh");
const CONTAINER_KEY = "sk-or-container-key";
const KEYCHAIN_KEY = "sk-or-keychain-key";
const INTERACTIVE_KEY = "sk-or-interactive-key";

const dirs: string[] = [];
after(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/**
 * `docker image inspect` answers with the image's labels in the format pi-run.sh asks for (or
 * fails when there is no image); `docker run` records the key from its environment, its
 * arguments and the role variables in its environment, then exits with STUB_DOCKER_EXIT (0).
 */
const DOCKER_STUB = `#!/usr/bin/env bash
if [[ "$1 $2" == "image inspect" ]]; then
  [[ -z "\${STUB_NO_IMAGE-}" ]] || { echo "Error response from daemon: No such image" >&2; exit 1; }
  echo "$STUB_IMAGE_LABELS"
  exit 0
fi
if [[ "$1" == run ]]; then
  printf '%s' "\${OPENROUTER_API_KEY-}" > "$STUB_DIR/docker-key"
  printf '%s\\n' "$@" > "$STUB_DIR/docker-args"
  {
    [[ -z "\${PI_RUN_ROLE+set}" ]] || echo "PI_RUN_ROLE=$PI_RUN_ROLE"
    [[ -z "\${PI_RUN_MODEL+set}" ]] || echo "PI_RUN_MODEL=$PI_RUN_MODEL"
    [[ -z "\${PI_RUN_THINKING+set}" ]] || echo "PI_RUN_THINKING=$PI_RUN_THINKING"
    [[ -z "\${PI_RUN_BASE+set}" ]] || echo "PI_RUN_BASE=$PI_RUN_BASE"
  } > "$STUB_DIR/docker-role-env"
  exit "\${STUB_DOCKER_EXIT:-0}"
fi
echo "docker stub: unexpected $*" >&2
exit 1
`;

/** `security find-generic-password` answers for one service, like the macOS Keychain. */
const SECURITY_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/security-calls"
if [[ "$1" == find-generic-password && "$2" == -a && "$4" == -s && "$6" == -w && "$5" == "\${STUB_KEYCHAIN_SERVICE-}" ]]; then
  echo "\${STUB_KEYCHAIN_KEY-}"
  exit 0
fi
echo "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." >&2
exit 44
`;

interface Run {
	status: number | null;
	stdout: string;
	stderr: string;
	/** The key `docker run` found in its environment; undefined when docker was not started. */
	dockerKey: string | undefined;
	dockerArgs: string;
	/** `NAME=value` lines of the PI_RUN_ROLE/MODEL/THINKING/BASE variables docker run saw. */
	dockerRoleEnv: string;
	securityCalls: string;
}

/** HEAD of this checkout: what the image's weaver.commit label has to equal. */
const HEAD = spawnSync("git", ["-C", WEAVER, "rev-parse", "HEAD"], { encoding: "utf-8" }).stdout.trim();
/** Labels of an image that scripts/build-image.sh built from HEAD with a clean working tree. */
const FRESH = `${HEAD}|0`;

function piRun(env: Record<string, string>, args = ["do the task"]): Run {
	const dir = mkdtempSync(join(tmpdir(), "weaver-pi-run-"));
	dirs.push(dir);
	const bin = join(dir, "bin");
	const repo = join(dir, "repo");
	mkdirSync(bin);
	mkdirSync(repo);
	for (const [name, script] of [["docker", DOCKER_STUB], ["security", SECURITY_STUB]] as const) {
		writeFileSync(join(bin, name), script);
		chmodSync(join(bin, name), 0o755);
	}
	const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf-8") : undefined);
	const result = spawnSync(PI_RUN, ["-C", repo, ...args], {
		encoding: "utf-8",
		env: {
			PATH: `${bin}:${process.env.PATH}`,
			HOME: dir,
			USER: userInfo().username,
			STUB_DIR: dir,
			STUB_IMAGE_LABELS: FRESH,
			PI_RUN_LOG_DIR: join(dir, "logs"),
			...env,
		},
	});
	return {
		status: result.status,
		stdout: result.stdout,
		stderr: result.stderr,
		dockerKey: read("docker-key"),
		dockerArgs: read("docker-args") ?? "",
		dockerRoleEnv: read("docker-role-env") ?? "",
		securityCalls: read("security-calls") ?? "",
	};
}

const keychain = { STUB_KEYCHAIN_SERVICE: "weaver-container-key", STUB_KEYCHAIN_KEY: KEYCHAIN_KEY };

function assertNoLeak(run: Run) {
	for (const key of [CONTAINER_KEY, KEYCHAIN_KEY, INTERACTIVE_KEY]) {
		assert.ok(!run.stdout.includes(key) && !run.stderr.includes(key), "the key is never printed");
		assert.ok(!run.dockerArgs.includes(key), "the key is not on docker's command line");
	}
	assert.match(run.dockerArgs, /^-e\nOPENROUTER_API_KEY$/m, "docker forwards the variable by name");
}

describe("docker/pi-run.sh container key", () => {
	it("prefers PI_RUN_OPENROUTER_API_KEY over the Keychain and the interactive key", () => {
		const run = piRun({ PI_RUN_OPENROUTER_API_KEY: CONTAINER_KEY, OPENROUTER_API_KEY: INTERACTIVE_KEY, ...keychain });
		assert.equal(run.status, 0, run.stderr);
		assert.equal(run.dockerKey, CONTAINER_KEY);
		assert.equal(run.securityCalls, "", "the Keychain is not asked when the variable is set");
		assertNoLeak(run);
	});

	it("reads the Keychain item weaver-container-key when the variable is not set", () => {
		const run = piRun({ OPENROUTER_API_KEY: INTERACTIVE_KEY, ...keychain });
		assert.equal(run.status, 0, run.stderr);
		assert.equal(run.dockerKey, KEYCHAIN_KEY, "the Keychain key wins over an exported interactive key");
		assert.equal(run.securityCalls.trim(), `find-generic-password -a ${userInfo().username} -s weaver-container-key -w`);
		assert.doesNotMatch(run.stderr, /warning/);
		assertNoLeak(run);
	});

	it("honours PI_RUN_KEYCHAIN_SERVICE", () => {
		const run = piRun({ PI_RUN_KEYCHAIN_SERVICE: "other-item", STUB_KEYCHAIN_SERVICE: "other-item", STUB_KEYCHAIN_KEY: KEYCHAIN_KEY });
		assert.equal(run.status, 0, run.stderr);
		assert.equal(run.dockerKey, KEYCHAIN_KEY);
		assert.match(run.securityCalls, /-s other-item -w/);
	});

	it("uses OPENROUTER_API_KEY only with PI_RUN_ALLOW_INTERACTIVE_KEY=1, and warns", () => {
		const run = piRun({ OPENROUTER_API_KEY: INTERACTIVE_KEY, PI_RUN_ALLOW_INTERACTIVE_KEY: "1" });
		assert.equal(run.status, 0, run.stderr);
		assert.equal(run.dockerKey, INTERACTIVE_KEY);
		assert.match(run.stderr, /warning: PI_RUN_ALLOW_INTERACTIVE_KEY=1: this run spends OPENROUTER_API_KEY, which has no credit limit/);
		assertNoLeak(run);
	});

	it("refuses to spend an exported OPENROUTER_API_KEY and names the Keychain command", () => {
		const run = piRun({ OPENROUTER_API_KEY: INTERACTIVE_KEY });
		assert.equal(run.status, 64);
		assert.equal(run.dockerKey, undefined, "docker is not started");
		assert.match(run.stderr, /security add-generic-password -U -a "[^"]+" -s weaver-container-key -w/);
		assert.match(run.stderr, /OPENROUTER_API_KEY is set but not used/);
		assert.match(run.stderr, /PI_RUN_ALLOW_INTERACTIVE_KEY=1/);
		assert.ok(!run.stderr.includes(INTERACTIVE_KEY) && !run.stdout.includes(INTERACTIVE_KEY), "the key is never printed");
	});

	it("refuses without any key, also for other values of PI_RUN_ALLOW_INTERACTIVE_KEY", () => {
		const none = piRun({});
		assert.equal(none.status, 64);
		assert.equal(none.dockerKey, undefined);
		assert.doesNotMatch(none.stderr, /OPENROUTER_API_KEY is set/);
		const wrongValue = piRun({ OPENROUTER_API_KEY: INTERACTIVE_KEY, PI_RUN_ALLOW_INTERACTIVE_KEY: "true" });
		assert.equal(wrongValue.status, 64, "only the value 1 allows the interactive key");
		assert.equal(wrongValue.dockerKey, undefined);
	});
});

describe("docker/pi-run.sh stale image", () => {
	const key = { PI_RUN_OPENROUTER_API_KEY: CONTAINER_KEY };
	const started = (run: Run) => run.dockerKey !== undefined;

	it("runs an image whose weaver.commit label is the repo's HEAD", () => {
		const run = piRun({ ...key, STUB_IMAGE_LABELS: FRESH });
		assert.equal(run.status, 0, run.stderr);
		assert.ok(started(run));
		assert.doesNotMatch(run.stderr, /stale/);
	});

	it("stops for an image built from another commit and names the rebuild command", () => {
		const run = piRun({ ...key, STUB_IMAGE_LABELS: "0123456789abcdef0123456789abcdef01234567|0" });
		assert.equal(run.status, 65);
		assert.ok(!started(run), "docker run is not started");
		assert.match(run.stderr, new RegExp(`image weaver-pi is stale: it was built from 0123456, the repo is at ${HEAD.slice(0, 7)}`));
		assert.match(run.stderr, /Build it again: .*\/scripts\/build-image\.sh/);
		assert.match(run.stderr, /PI_RUN_ALLOW_STALE_IMAGE=1/);
	});

	it("stops for an image built from a working tree with uncommitted changes", () => {
		const run = piRun({ ...key, STUB_IMAGE_LABELS: `${HEAD}|1` });
		assert.equal(run.status, 65);
		assert.ok(!started(run));
		assert.match(run.stderr, /uncommitted changes \(weaver\.dirty=1\)/);
	});

	it("stops for an image without the label, as plain docker build leaves it", () => {
		for (const labels of ["|", "<no value>|<no value>"]) {
			const run = piRun({ ...key, STUB_IMAGE_LABELS: labels });
			assert.equal(run.status, 65, labels);
			assert.ok(!started(run));
			assert.match(run.stderr, /has no weaver\.commit label/);
		}
	});

	it("PI_RUN_ALLOW_STALE_IMAGE=1 runs a stale image with a warning; other values do not", () => {
		for (const labels of ["0123456789abcdef0123456789abcdef01234567|0", `${HEAD}|1`, "|"]) {
			const run = piRun({ ...key, STUB_IMAGE_LABELS: labels, PI_RUN_ALLOW_STALE_IMAGE: "1" });
			assert.equal(run.status, 0, run.stderr);
			assert.ok(started(run), labels);
			assert.match(run.stderr, /warning: PI_RUN_ALLOW_STALE_IMAGE=1: running image weaver-pi although/);
		}
		const run = piRun({ ...key, STUB_IMAGE_LABELS: `${HEAD}|1`, PI_RUN_ALLOW_STALE_IMAGE: "yes" });
		assert.equal(run.status, 65);
	});

	it("stops when the image does not exist, override or not", () => {
		const run = piRun({ ...key, PI_RUN_ALLOW_STALE_IMAGE: "1", STUB_NO_IMAGE: "1" });
		assert.equal(run.status, 65);
		assert.ok(!started(run), "docker run would try to pull the name from a registry");
		assert.match(run.stderr, /image weaver-pi not found .*Build it: .*\/scripts\/build-image\.sh/);
	});

	it("checks the key before the image, so a missing key is reported first", () => {
		const run = piRun({ STUB_IMAGE_LABELS: "|" });
		assert.equal(run.status, 64);
	});
});

describe("docker/pi-run.sh role runs", () => {
	const key = { PI_RUN_OPENROUTER_API_KEY: CONTAINER_KEY };
	const FLASH = "openrouter/deepseek/deepseek-v4.1-flash-1017";
	const GLM = "openrouter/z-ai/glm-5.3";
	const KIMI = "openrouter/moonshotai/kimi-k3.1-pro";
	const started = (run: Run) => run.dockerKey !== undefined;
	/** The variables pi-run.sh forwarded by name (`-e NAME`), in order. */
	const forwarded = (run: Run) => [...run.dockerArgs.matchAll(/^-e\n(PI_RUN_\w+)$/gm)].map((match) => match[1]);

	it("plain mode forwards no role variable, even when the caller's environment has them", () => {
		const run = piRun({ ...key, PI_RUN_ROLE: "scout", PI_RUN_MODEL: GLM, PI_RUN_THINKING: "max", PI_RUN_BASE: "main" });
		assert.equal(run.status, 0, run.stderr);
		assert.deepEqual(forwarded(run), []);
		assert.match(run.stdout, /^run \d{8}-\d{6}-repo: /m, "the run id names no role");
		assert.match(run.stdout, /^result: ok$/m);
		assert.deepEqual(run.dockerArgs.trim().split("\n").slice(-2), ["weaver-pi", "do the task"], "task.sh gets the task as before");
	});

	it("--role scout forwards the role and its default model and thinking by name", () => {
		const run = piRun(key, ["--role", "scout", "find the gate"]);
		assert.equal(run.status, 0, run.stderr);
		assert.deepEqual(forwarded(run), ["PI_RUN_ROLE", "PI_RUN_MODEL", "PI_RUN_THINKING"]);
		assert.equal(run.dockerRoleEnv, `PI_RUN_ROLE=scout\nPI_RUN_MODEL=${FLASH}\nPI_RUN_THINKING=low\n`);
		assert.ok(!run.dockerArgs.includes(FLASH), "values reach docker through its environment, not its command line");
		assert.deepEqual(run.dockerArgs.trim().split("\n").slice(-1), ["find the gate"], "task.sh keeps its signature");
		assert.match(run.stdout, /^run \d{8}-\d{6}-repo-scout: /m, "the run id names the role");
		assert.match(run.stdout, new RegExp(`^result: ok \\(role scout, model ${FLASH}, thinking low\\)$`, "m"));
		assertNoLeak(run);
	});

	it("--role reviewer runs on Kimi K3.1 Pro at max against main by default", () => {
		const run = piRun(key, ["--role", "reviewer", "add a greeting"]);
		assert.equal(run.status, 0, run.stderr);
		assert.deepEqual(forwarded(run), ["PI_RUN_ROLE", "PI_RUN_MODEL", "PI_RUN_THINKING", "PI_RUN_BASE"]);
		assert.equal(run.dockerRoleEnv, `PI_RUN_ROLE=reviewer\nPI_RUN_MODEL=${KIMI}\nPI_RUN_THINKING=max\nPI_RUN_BASE=main\n`);
	});

	it("takes the caller's model, thinking and base, in any order and with -C after them", () => {
		const dir = mkdtempSync(join(tmpdir(), "weaver-pi-run-other-"));
		dirs.push(dir);
		const run = piRun(key, ["--base", "origin/main", "--thinking", "high", "--model", GLM, "--role", "reviewer", "-C", dir, "add a greeting"]);
		assert.equal(run.status, 0, run.stderr);
		assert.equal(run.dockerRoleEnv, `PI_RUN_ROLE=reviewer\nPI_RUN_MODEL=${GLM}\nPI_RUN_THINKING=high\nPI_RUN_BASE=origin/main\n`);
		assert.match(run.dockerArgs, new RegExp(`^${realpathSync(dir)}:/workspace$`, "m"), "the last -C names the repository");
	});

	it("does not forward a PI_RUN_BASE from the caller's environment to a role without a base", () => {
		const run = piRun({ ...key, PI_RUN_BASE: "main" }, ["--role", "worker", "add a greeting"]);
		assert.equal(run.status, 0, run.stderr);
		assert.deepEqual(forwarded(run), ["PI_RUN_ROLE", "PI_RUN_MODEL", "PI_RUN_THINKING"]);
	});

	it("exits 64 for every wrong call, before the key, the image and docker run", () => {
		const wrong: [string[], RegExp][] = [
			[["--role", "oracle", "t"], /--role must be one of scout, planner, worker, reviewer/],
			[["--role", "scout", "--model", "router/escalate", "t"], /--model router\/escalate is not allowed/],
			[["--role", "scout", "--model", "openrouter/openai/gpt-5", "t"], new RegExp(`is not allowed; use one of ${FLASH}, ${GLM}, ${KIMI}`)],
			[["--role", "scout", "--model", "glm", "t"], /--model glm is not allowed/],
			[["--role", "scout", "--thinking", "maximum", "t"], /--thinking must be one of off, minimal, low, medium, high, xhigh, max/],
			[["--role", "worker", "--base", "main", "t"], /--base only works with --role reviewer/],
			[["--role", "reviewer", "--base", "main;rm -rf .", "t"], /is not a valid ref name/],
			[["--role", "reviewer", "--base", "-x", "t"], /is not a valid ref name/],
			[["--model", GLM, "t"], /--model, --thinking and --base need --role/],
			[["--thinking", "high", "t"], /need --role/],
			[["--base", "main", "t"], /need --role/],
			[["--role"], /--role needs a value/],
			[["--role", "", "t"], /--role needs a value/],
			[["--role", "scout", "--model"], /--model needs a value/],
			[["--role", "scout", "--role", "worker", "t"], /--role given twice/],
			[["--rol", "scout", "t"], /unknown option --rol/],
			[["--role", "scout"], /usage: /],
		];
		for (const [args, message] of wrong) {
			const run = piRun({ ...key, STUB_IMAGE_LABELS: FRESH }, args);
			assert.equal(run.status, 64, `${args.join(" ")}: ${run.stderr}`);
			assert.ok(!started(run), `${args.join(" ")}: docker run is not started`);
			assert.match(run.stderr, message, args.join(" "));
			assert.match(run.stderr, /usage: .*pi-run\.sh \[-C <repo>\] \[--role <role>\] \[--model <provider\/id>\] \[--thinking <level>\] \[--base <ref>\] "<task>"/);
			assert.equal(run.securityCalls, "", "the key is not looked up");
		}
	});

	it("checks the key after a valid call, and the image after the key", () => {
		const noKey = piRun({}, ["--role", "scout", "t"]);
		assert.equal(noKey.status, 64);
		assert.match(noKey.stderr, /no container key/);
		const stale = piRun({ ...key, STUB_IMAGE_LABELS: "|" }, ["--role", "scout", "t"]);
		assert.equal(stale.status, 65);
	});

	it("reads exit 4 of a read-only role as a changed repository", () => {
		for (const role of ["scout", "planner", "reviewer"]) {
			const run = piRun({ ...key, STUB_DOCKER_EXIT: "4" }, ["--role", role, "t"]);
			assert.equal(run.status, 4);
			assert.match(run.stdout, new RegExp(`^result: read-only role changed the repository \\(role ${role}, model `, "m"));
		}
	});

	it("keeps exit 4 as Pi's exit code for the worker and in plain mode", () => {
		const worker = piRun({ ...key, STUB_DOCKER_EXIT: "4" }, ["--role", "worker", "t"]);
		assert.equal(worker.status, 4);
		assert.match(worker.stdout, /^result: pi failed \(exit 4\) \(role worker, /m);
		const plain = piRun({ ...key, STUB_DOCKER_EXIT: "4" });
		assert.equal(plain.status, 4);
		assert.match(plain.stdout, /^result: pi failed \(exit 4\)$/m);
	});

	it("names the role in the result of a red gate", () => {
		const run = piRun({ ...key, STUB_DOCKER_EXIT: "2" }, ["--role", "worker", "t"]);
		assert.equal(run.status, 2);
		assert.match(run.stdout, new RegExp(`^result: gate red after the run \\(role worker, model ${FLASH}, thinking high\\)$`, "m"));
	});
});

describe("scripts/build-image.sh", () => {
	/** A scratch repository with a copy of the script; `docker build` only records its arguments. */
	function scratchRepo() {
		// The script names its own directory with `pwd -P`; on macOS tmpdir() is under /var, a symlink
		// to /private/var, so compare against the resolved path.
		const dir = realpathSync(mkdtempSync(join(tmpdir(), "weaver-build-image-")));
		dirs.push(dir);
		const repo = join(dir, "repo");
		mkdirSync(join(repo, "scripts"), { recursive: true });
		mkdirSync(join(repo, "docker"));
		mkdirSync(join(dir, "bin"));
		copyFileSync(join(WEAVER, "scripts/build-image.sh"), join(repo, "scripts/build-image.sh"));
		chmodSync(join(repo, "scripts/build-image.sh"), 0o755);
		writeFileSync(join(repo, "docker/Dockerfile.pi"), "FROM scratch\n");
		writeFileSync(join(dir, "bin/docker"), `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "$STUB_DIR/docker-args"\n`);
		chmodSync(join(dir, "bin/docker"), 0o755);
		const git = (...args: string[]) => spawnSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf-8" });
		git("init", "-q");
		git("add", "-A");
		git("commit", "-qm", "init");
		const build = (env: Record<string, string> = {}, ...args: string[]) => {
			const result = spawnSync(join(repo, "scripts/build-image.sh"), args, {
				encoding: "utf-8",
				env: { PATH: `${join(dir, "bin")}:${process.env.PATH}`, HOME: dir, STUB_DIR: dir, ...env },
			});
			const recorded = existsSync(join(dir, "docker-args")) ? readFileSync(join(dir, "docker-args"), "utf-8").trim().split("\n") : [];
			return { ...result, args: recorded };
		};
		return { repo, head: git("rev-parse", "HEAD").stdout.trim(), build };
	}

	it("labels the image with HEAD and weaver.dirty=0 for a clean working tree", () => {
		const { repo, head, build } = scratchRepo();
		const result = build();
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(result.args, [
			"build",
			"-t",
			"weaver-pi",
			"-f",
			join(repo, "docker/Dockerfile.pi"),
			"--label",
			`weaver.commit=${head}`,
			"--label",
			"weaver.dirty=0",
			repo,
		]);
		assert.equal(result.stderr, "");
	});

	it("labels weaver.dirty=1 and warns when the working tree has uncommitted changes", () => {
		const dirty = scratchRepo();
		writeFileSync(join(dirty.repo, "docker/Dockerfile.pi"), "FROM scratch\n# changed\n");
		const result = dirty.build();
		assert.equal(result.status, 0, result.stderr);
		assert.ok(result.args.includes(`weaver.commit=${dirty.head}`));
		assert.ok(result.args.includes("weaver.dirty=1"));
		assert.match(result.stderr, /warning: the working tree has uncommitted changes/);
		assert.match(result.stderr, /M docker\/Dockerfile\.pi/);
	});

	it("honours PI_IMAGE and passes extra arguments to docker build", () => {
		const { repo, build } = scratchRepo();
		const result = build({ PI_IMAGE: "weaver-test" }, "--no-cache");
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.args[2], "weaver-test");
		assert.deepEqual(result.args.slice(-2), ["--no-cache", repo]);
	});
});
