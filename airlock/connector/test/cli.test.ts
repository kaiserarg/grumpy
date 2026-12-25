import { type ChildProcess, execFile, spawn } from "node:child_process";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Plan } from "../../src/gate/messages.ts";
import { keyId } from "../../src/gate/sign.ts";
import type { Settings } from "../src/executor.ts";
import { type Folders, folders } from "../src/local.ts";
import { grouped, plain, planLines } from "../src/show.ts";
import { fakeService } from "./fake-service.ts";
import { newKeys, rules } from "./service.ts";

const CLI = join(import.meta.dirname, "../src/cli.ts");
let base: string;
let at: Folders;
const cleanups: (() => unknown)[] = [];

beforeEach(async () => {
	base = await realpath(await mkdtemp(join(tmpdir(), "airlock-cli-")));
	at = folders({ AIRLOCK_CONFIG: join(base, "etc"), AIRLOCK_STATE: join(base, "state") });
});
afterEach(async () => {
	for (const clean of cleanups.splice(0).reverse()) await clean();
});

const environment = () => ({ ...process.env, AIRLOCK_CONFIG: at.config, AIRLOCK_STATE: at.state });
const airlock = (...given: string[]) =>
	new Promise<{ code: number; out: string; err: string }>((resolve) => {
		const child = execFile(
			process.execPath,
			[CLI, ...given],
			{ env: environment() },
			(error, out, err) => resolve({ code: error ? Number(error.code ?? 1) : 0, out, err }),
		);
		child.stdin?.end();
	});

/** Enrolls with a fake service, and points the settings at its other half. */
async function enrolled() {
	const service = await fakeService("server1");
	const enrolling = createServer(async (request, response) => {
		let text = "";
		for await (const part of request) text += part;
		service.connectorKey = JSON.parse(text).publicKey;
		response.end(
			JSON.stringify({
				serverId: "server1",
				serverName: "Shop",
				workspaceKey: service.keys.publicKey,
			}),
		);
	});
	await new Promise<void>((done) => enrolling.listen(0, "127.0.0.1", done));
	cleanups.push(
		() => service.stop(),
		() => enrolling.close(),
	);
	const url = `http://127.0.0.1:${(enrolling.address() as AddressInfo).port}`;
	const result = await airlock("enroll", url, "CODE-CODE");
	const settings = async () => JSON.parse(await readFile(at.settingsFile, "utf8")) as Settings;
	const change = async (changes: Partial<Settings>) =>
		writeFile(at.settingsFile, JSON.stringify({ ...(await settings()), ...changes }));
	await change({ service: service.url });
	return { service, result, settings, change };
}

describe("the command", () => {
	it("explains itself, and tells wrong use from failure", async () => {
		const help = await airlock("--help");
		expect(help.code).toBe(0);
		expect(help.out).toContain("Early preview: do not use on production");
		const mistakes = [[], ["dance"], ["run", "--fast"], ["devices", "accept"], ["enroll"]];
		await Promise.all(
			mistakes.map(async (wrong) => {
				const { code, err } = await airlock(...wrong);
				expect([wrong, code]).toEqual([wrong, 2]);
				expect(err).toContain("airlock --help");
			}),
		);
		const { code, err } = await airlock("status");
		expect(code).toBe(1);
		expect(err).toContain("airlock enroll");
	});

	it("enrolls once, with rules that let nothing change by itself", async () => {
		const { result, settings } = await enrolled();
		expect(result).toMatchObject({ code: 0, err: "" });
		expect(result.out).toContain('Connected as "Shop"');
		expect(JSON.parse(await readFile(at.policyFile, "utf8"))).toEqual({ version: 1, rules: [] });
		expect((await stat(at.settingsFile)).mode & 0o777).toBe(0o640);
		expect(await settings()).toMatchObject({ folders: [], devices: [] });
		expect((await airlock("policy", "check")).code).toBe(0);
		const again = await airlock("enroll", "http://127.0.0.1:1", "CODE");
		expect(again.code).toBe(1);
		expect(again.err).toContain("already enrolled");
	});

	it("accepts, lists and removes phones by the name the app shows", async () => {
		const { settings } = await enrolled();
		const { publicKey } = await newKeys();
		const short = await keyId(publicKey);
		const unsure = await airlock("devices", "accept", publicKey, "--name", "Ada's phone");
		expect(unsure.code).toBe(1);
		expect(unsure.out).toContain(grouped(short));
		expect((await settings()).devices).toEqual([]);
		const accepted = await airlock(
			"devices",
			"accept",
			publicKey,
			"--name",
			"Ada's phone",
			"--yes",
		);
		expect(accepted).toMatchObject({ code: 0, err: "" });
		expect(accepted.out).toContain(grouped(short));
		expect((await settings()).devices).toEqual([{ key: short, publicKey, name: "Ada's phone" }]);
		expect((await airlock("devices", "accept", publicKey, "--name", "Again", "--yes")).code).toBe(
			1,
		);
		expect((await airlock("devices", "accept", "nonsense", "--name", "Bad", "--yes")).code).toBe(1);
		expect((await airlock("devices", "list")).out).toBe(`${grouped(short)}  Ada's phone\n`);
		expect((await airlock("devices", "remove", grouped(short))).code).toBe(0);
		expect((await settings()).devices).toEqual([]);
	});

	it("lets agents into a folder only if it is safe to", async () => {
		const { settings } = await enrolled();
		const open = join(base, "srv");
		await mkdir(open, { mode: 0o755 });
		const loose = join(base, "loose");
		await mkdir(loose);
		await chmod(loose, 0o777);
		await symlink(open, join(base, "link"));
		const refused = [
			"/",
			"srv",
			"/etc/ssh",
			`${open}/../srv`,
			loose,
			join(base, "link"),
			join(base, "gone"),
		];
		// Side by side, because each starts a program of its own.
		await Promise.all(
			refused.map(async (bad) => {
				const { code, err } = await airlock("folders", "add", bad);
				expect([bad, code, err.length > 0]).toEqual([bad, 1, true]);
			}),
		);
		expect((await settings()).folders).toEqual([]);
		expect(await airlock("folders", "add", `${open}/`)).toMatchObject({ code: 0, err: "" });
		expect((await airlock("folders", "add", open)).code).toBe(1);
		expect((await settings()).folders).toEqual([open]);
		expect((await airlock("folders", "list")).out).toBe(`${open}\n`);
		expect((await airlock("folders", "remove", open)).code).toBe(0);
		expect((await settings()).folders).toEqual([]);
	});

	it("finds mistakes in the rules", async () => {
		await enrolled();
		await writeFile(at.policyFile, '{"version":1,"rules":[{"id":"a","outcome":"maybe"}]}');
		const { code, err } = await airlock("policy", "check");
		expect(code).toBe(1);
		expect(err).toContain("nothing at all is allowed");
	});
});

describe("running", () => {
	let child: ChildProcess;
	const start = async () => {
		let output = "";
		child = spawn(process.execPath, [CLI, "run", "--in-process"], { env: environment() });
		for (const stream of [child.stdout, child.stderr])
			stream?.on("data", (part) => {
				output += part;
			});
		const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
		cleanups.push(() => child.kill("SIGKILL") && ended);
		return { ended, output: () => output };
	};

	it("changes a file after approval on the server, pauses, and stops cleanly", async () => {
		const { service, change } = await enrolled();
		const open = join(base, "srv");
		const file = join(open, "app.conf");
		await mkdir(open);
		await writeFile(file, "one\ntwo\n");
		await change({ folders: [open] });
		await writeFile(
			at.policyFile,
			JSON.stringify(rules({ outcome: "approve", critical: true, kinds: ["file.write"] })),
		);
		const { ended, output } = await start();
		await vi.waitFor(() => expect(service.socket, output()).not.toBeNull(), 20_000);
		expect(output()).toContain("for tests only");

		const ask = (operationId: string, content: string) =>
			service.send({
				type: "ask",
				operationId,
				operation: { kind: "file.write", path: file, content },
				policy: rules(),
				askedBy: "Agent",
			});
		await ask("op1", "one\nthree\n");
		await vi.waitFor(() => expect(service.answers()).toHaveLength(1), 20_000);
		const waiting = service.answers()[0]?.answer;
		if (waiting?.state !== "waiting") throw new Error(JSON.stringify(waiting));
		const status = await airlock("status");
		expect(status.out).toMatch(/Connector: running[\s\S]*Helper: {4}running/);
		expect(status.out).toMatch(/op1 .*needs airlock approve/);

		// Without a person at the keyboard, the exact plan has to be named.
		const shown = await airlock("approve", "op1");
		expect(shown.code).toBe(1);
		expect(shown.out).toContain("  - two\n  + three\n");
		expect((await airlock("approve", "op1", "--plan", "0".repeat(64))).code).toBe(1);
		expect(await readFile(file, "utf8")).toBe("one\ntwo\n");
		expect((await airlock("approve", "op1", "--plan", waiting.planHash)).code).toBe(0);
		await vi.waitFor(
			() =>
				expect(service.answers().at(-1)?.answer, output()).toMatchObject({
					state: "done",
					undoable: true,
				}),
			20_000,
		);
		expect(await readFile(file, "utf8")).toBe("one\nthree\n");

		expect((await airlock("pause")).code).toBe(0);
		await ask("op2", "four\n");
		await vi.waitFor(
			() =>
				expect(service.answers().at(-1)).toMatchObject({
					operationId: "op2",
					answer: { state: "refused" },
				}),
			20_000,
		);
		expect((await airlock("status")).out).toContain("PAUSED");
		expect((await airlock("resume")).code).toBe(0);
		await ask("op3", "four\n");
		await vi.waitFor(
			() =>
				expect(service.answers().at(-1)).toMatchObject({
					operationId: "op3",
					answer: { state: "waiting" },
				}),
			20_000,
		);

		child.kill("SIGTERM");
		expect(await ended).toBe(0);
		expect((await airlock("status")).out).toMatch(
			/Connector: not running[\s\S]*Helper: {4}not running/,
		);
	});

	it.runIf(process.getuid?.() === 0)("refuses to run the connector as root", async () => {
		await enrolled();
		const { code, err } = await airlock("run");
		expect(code).toBe(1);
		expect(err).toContain("must not run as root");
	});
});

describe("what is shown before approving", () => {
	const plan: Plan = {
		v: 1,
		operationId: "op1",
		serverId: "server1",
		operation: { kind: "file.write", path: "/srv/a", content: "\u001b[2Jx" },
		policyHash: "0".repeat(64),
		decision: { outcome: "approve", critical: true, reason: "Critical", ruleId: null },
		summary: "Write /srv/a\u001b[1A",
		preview: {
			type: "file",
			path: "/srv/a",
			before: "safe\nsame",
			after: "\u001b[2J\u202egone\nsame",
			mode: "0644",
		},
		before: null,
		after: null,
		rows: null,
		undoable: true,
		createdAt: 0,
	};
	it("spells out codes that could redraw the screen", () => {
		const text = planLines(plan).join("\n");
		expect(text).toContain("  - safe\n  + \\u{1b}[2J\\u{202e}gone\n    (1 line stays the same)");
		expect(text.replaceAll("\n", "")).not.toMatch(/[\p{Cc}\p{Cf}]/u);
		// A filler letter: it takes no part in the classes for control or format characters.
		expect(plain("a\u3164b")).toBe("a\\u{3164}b");
		expect(plain("a\r\u200bb")).toBe("a\\u{d}\\u{200b}b");
	});
	it("says when a table's rows aren't all shown", () => {
		const lines = planLines({
			...plan,
			preview: {
				type: "rows",
				table: "shop/public.orders",
				columns: ["id", "paid"],
				key: ["id"],
				changes: [{ before: ["1", "f"], after: ["1", "t"] }],
				more: 36,
			},
		});
		expect(lines).toContain("  - id=1, paid=f");
		expect(lines).toContain("  + id=1, paid=t");
		expect(lines).toContain("  and 36 more rows that aren't shown");
	});
});

it("installs the same versions as the ones tested here", async () => {
	const json = async (file: string) =>
		JSON.parse(await readFile(join(import.meta.dirname, file), "utf8"));
	const wanted = (await json("../install/package.json")).dependencies as Record<string, string>;
	const { packages } = await json("../install/package-lock.json");
	expect(Object.keys(wanted).sort()).toEqual(["pg", "zod"]);
	for (const [name, version] of Object.entries(wanted)) {
		expect((await json(`../../node_modules/${name}/package.json`)).version).toBe(version);
		expect(packages[`node_modules/${name}`].version).toBe(version);
	}
});
