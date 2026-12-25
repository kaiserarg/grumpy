import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Output, Plan } from "../../src/gate/messages.ts";
import type { OperationOf } from "../../src/gate/operations.ts";
import type { Context, Draft } from "../src/executor.ts";
import { Refusal } from "../src/executor.ts";
import { fileExecutors, MAX_FILE } from "../src/files.ts";
import { runnerFor } from "../src/registry.ts";
import { restorePointsIn } from "../src/restore.ts";
import { hideInPlan } from "../src/secrets.ts";

const me = process.getuid?.() ?? 0;
const isRoot = me === 0;

let base: string;
let site: string;
let outside: string;
let saved: Map<string, unknown>;
let context: Context;
let files: ReturnType<typeof fileExecutors>;

beforeEach(() => {
	base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "airlock-files-")));
	site = join(base, "site");
	outside = join(base, "outside");
	for (const folder of [site, outside, join(base, "state")]) fs.mkdirSync(folder, { mode: 0o755 });
	fs.writeFileSync(join(outside, "secret"), "OUTSIDE");
	saved = new Map();
	context = {
		operationId: "op1",
		signal: new AbortController().signal,
		settings: {
			serverId: "s",
			service: "https://example.com",
			workspaceKey: "",
			folders: [site],
			databases: {},
			dockerSocket: null,
			devices: [],
			stateFolder: join(base, "state"),
		},
		restorePoints: {
			save: async (id, _kind, data) => {
				saved.set(id, structuredClone(data));
			},
			load: async () => null,
		},
	};
	// The temporary folder is open to everyone, so owners are checked from our own folder down.
	files = fileExecutors({ uids: [0, me], from: base });
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const planOf = (draft: Draft) => draft as Plan;
const write = (path: string, content: string) =>
	({ kind: "file.write", path, content }) satisfies OperationOf<"file.write">;
const remove = (path: string) =>
	({ kind: "file.delete", path }) satisfies OperationOf<"file.delete">;
const read = (path: string, offset = 0, length = 65536) =>
	files["file.read"]({ kind: "file.read", path, offset, length }, context);
const textOf = (output: Output) => (output.type === "text" ? output.text : "");

async function doWrite(path: string, content: string) {
	const plan = planOf(await files["file.write"].plan(write(path, content), context));
	await files["file.write"].run(write(path, content), plan, context);
	return plan;
}
async function doDelete(path: string) {
	const plan = planOf(await files["file.delete"].plan(remove(path), context));
	await files["file.delete"].run(remove(path), plan, context);
}
async function undo() {
	const data = saved.get("op1");
	const plan = planOf(await files["file.write"].planUndo(data, context));
	await files["file.write"].runUndo(data, plan, context);
	return plan;
}
const leftovers = () => fs.readdirSync(site).filter((name) => name.startsWith(".airlock-"));

/** Every way in, for paths that none of them may accept. */
async function expectAllRefused(path: string) {
	await expect(read(path), `read ${path}`).rejects.toThrow(Refusal);
	const list = files["file.list"]({ kind: "file.list", path }, context);
	await expect(list, `list ${path}`).rejects.toThrow(Refusal);
	const planned = files["file.write"].plan(write(path, "x"), context);
	await expect(planned, `write ${path}`).rejects.toThrow(Refusal);
	const deleted = files["file.delete"].plan(remove(path), context);
	await expect(deleted, `delete ${path}`).rejects.toThrow(Refusal);
	expect(fs.readFileSync(join(outside, "secret"), "utf8")).toBe("OUTSIDE");
}

describe("changing and undoing a file", () => {
	it("restores identical bytes, owner and mode after a write (test 11)", async () => {
		const path = join(site, "app.conf");
		const before = "\ufeffä line\r\nno newline at the end 🙂";
		fs.writeFileSync(path, before);
		if (isRoot) fs.chownSync(path, 1234, 2345);
		fs.chmodSync(path, 0o640);
		const bytes = fs.readFileSync(path);
		const owner = fs.statSync(path);

		const plan = await doWrite(path, "new\n");
		expect(plan).toMatchObject({
			preview: { type: "file", path, before, after: "new\n", mode: "0640" },
			undoable: true,
		});
		expect(plan.before).not.toBe(plan.after);
		expect(fs.readFileSync(path, "utf8")).toBe("new\n");
		const same = { uid: owner.uid, gid: owner.gid, mode: owner.mode };
		expect(fs.statSync(path)).toMatchObject(same);

		expect((await undo()).summary).toBe(`Put ${path} back as it was`);
		expect(fs.readFileSync(path).equals(bytes)).toBe(true);
		expect(fs.statSync(path)).toMatchObject(same);
		expect(leftovers()).toEqual([]);
	});

	it("restores a deleted file with its owner and mode", async () => {
		const path = join(site, "run.sh");
		fs.writeFileSync(path, "#!/bin/sh\n");
		if (isRoot) fs.chownSync(path, 1234, 2345);
		fs.chmodSync(path, 0o750);
		const { uid, gid, mode } = fs.statSync(path);
		await doDelete(path);
		expect(fs.existsSync(path)).toBe(false);
		await undo();
		expect(fs.readFileSync(path, "utf8")).toBe("#!/bin/sh\n");
		expect(fs.statSync(path)).toMatchObject({ uid, gid, mode, nlink: 1 });
		expect(leftovers()).toEqual([]);
	});

	it("removes a file it created", async () => {
		const path = join(site, "new.txt");
		const plan = await doWrite(path, "hello");
		expect(plan).toMatchObject({ before: null, preview: { before: null, mode: "0644" } });
		expect(fs.statSync(path)).toMatchObject({ nlink: 1 });
		expect(fs.statSync(path).mode & 0o777).toBe(0o644);
		await undo();
		expect(fs.existsSync(path)).toBe(false);
	});

	it("undoes by the operation's id, from a restore point on disk", async () => {
		context.restorePoints = restorePointsIn(join(base, "state/restore"));
		const runner = runnerFor(files);
		const path = join(site, "a");
		const before = "\ufeffone\r\n\u2028🙂";
		fs.writeFileSync(path, before);
		await runner.run(
			write(path, "two"),
			planOf(await runner.plan(write(path, "two"), context)),
			context,
		);
		expect(fs.readFileSync(path, "utf8")).toBe("two");
		const back = { kind: "undo", operationId: "op1" } as const;
		const later = { ...context, operationId: "op2" };
		await runner.run(back, planOf(await runner.plan(back, later)), later);
		expect(fs.readFileSync(path).equals(Buffer.from(before))).toBe(true);
	});

	it("refuses to undo if the file changed since (test 12)", async () => {
		const path = join(site, "a");
		fs.writeFileSync(path, "one");
		await doWrite(path, "two");
		fs.writeFileSync(path, "three");
		await expect(undo()).rejects.toThrow("was changed after this operation");
		expect(fs.readFileSync(path, "utf8")).toBe("three");

		fs.writeFileSync(path, "two");
		fs.chmodSync(path, 0o600);
		await expect(undo()).rejects.toThrow(Refusal);
	});

	it("refuses to undo a delete over a file made since", async () => {
		const path = join(site, "a");
		fs.writeFileSync(path, "one");
		await doDelete(path);
		const plan = planOf(await files["file.delete"].planUndo(saved.get("op1"), context));
		fs.writeFileSync(path, "someone else's");
		const late = files["file.delete"].runUndo(saved.get("op1"), plan, context);
		await expect(late).rejects.toThrow(Refusal);
		expect(fs.readFileSync(path, "utf8")).toBe("someone else's");
	});

	it("refuses to run if the file isn't what the plan showed", async () => {
		const path = join(site, "a");
		fs.writeFileSync(path, "one");
		const plan = planOf(await files["file.write"].plan(write(path, "two"), context));
		fs.writeFileSync(path, "ONE");
		await expect(files["file.write"].run(write(path, "two"), plan, context)).rejects.toThrow(
			"changed since this was planned",
		);
		fs.writeFileSync(path, "one");
		await expect(files["file.write"].run(write(path, "other"), plan, context)).rejects.toThrow(
			Refusal,
		);
		expect(fs.readFileSync(path, "utf8")).toBe("one");
		expect(saved.size).toBe(0);
	});

	it("changes nothing if the restore point can't be saved (test 14)", async () => {
		const path = join(site, "a");
		fs.writeFileSync(path, "one");
		context.restorePoints.save = async () => {
			throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
		};
		await expect(doWrite(path, "two")).rejects.toThrow("ENOSPC");
		await expect(doDelete(path)).rejects.toThrow("ENOSPC");
		await expect(doWrite(join(site, "b"), "two")).rejects.toThrow("ENOSPC");
		expect(fs.readdirSync(site)).toEqual(["a"]);
		expect(fs.readFileSync(path, "utf8")).toBe("one");
	});

	it("changes nothing once its time is up", async () => {
		const path = join(site, "a");
		fs.writeFileSync(path, "one");
		const abort = new AbortController();
		context.signal = abort.signal;
		context.restorePoints.save = async () => abort.abort();
		await expect(doWrite(path, "two")).rejects.toThrow();
		expect(fs.readFileSync(path, "utf8")).toBe("one");
	});

	it("refuses a change made while the restore point was being saved", async () => {
		const path = join(site, "a");
		fs.writeFileSync(path, "one");
		context.restorePoints.save = async () => fs.writeFileSync(path, "theirs");
		await expect(doWrite(path, "two")).rejects.toThrow(Refusal);
		expect(fs.readFileSync(path, "utf8")).toBe("theirs");
		expect(leftovers()).toEqual([]);

		context.restorePoints.save = async () => fs.writeFileSync(join(site, "b"), "theirs");
		await expect(doWrite(join(site, "b"), "two")).rejects.toThrow(Refusal);
		expect(fs.readFileSync(join(site, "b"), "utf8")).toBe("theirs");
	});
});

describe("changing part of a file", () => {
	const env = "PORT=1\nDB_PASSWORD=correct-horse-9\nHOST=a.example\n";
	const edit = (find: string, replace: string) =>
		({
			kind: "file.edit",
			path: join(site, ".env"),
			find,
			replace,
		}) satisfies OperationOf<"file.edit">;
	const plan = (find: string, replace: string) =>
		files["file.edit"].plan(edit(find, replace), context);
	const now = () => fs.readFileSync(join(site, ".env"), "utf8");
	beforeEach(() => fs.writeFileSync(join(site, ".env"), env));

	it("keeps the rest, hidden secrets included, and can be undone", async () => {
		const operation = edit("PORT=1\n", "PORT=$& 2\n");
		const planned = planOf(await files["file.edit"].plan(operation, context));
		const shown = hideInPlan({ ...planned, operation }).preview;
		expect(JSON.stringify(shown)).not.toContain("horse");
		expect(shown).toMatchObject({
			after: expect.stringContaining("PORT=$& 2\nDB_PASSWORD=[hidden 1"),
		});
		await files["file.edit"].run(operation, planned, context);
		expect(now()).toBe(env.replace("1", () => "$& 2"));
		await undo();
		expect(now()).toBe(env);
	});

	it("needs the text to be there exactly once", async () => {
		await expect(plan("PORT=2", "x")).rejects.toThrow("isn't in");
		await expect(plan("=", "x")).rejects.toThrow("more than once");
		fs.writeFileSync(join(site, ".env"), "aaa");
		await expect(plan("aa", "x")).rejects.toThrow("more than once");
		fs.rmSync(join(site, ".env"));
		await expect(plan("a", "x")).rejects.toThrow("There is no file");
	});

	it("doesn't tell a right guess at a secret from a wrong one", async () => {
		const answer = (find: string) => plan(find, "x").then(String, (error: Error) => error.message);
		const wrong = await answer("DB_PASSWORD=wrong");
		expect(wrong).toContain("isn't in");
		for (const guess of ["DB_PASSWORD=c", "correct-horse-9", "horse", "9\nHOST"]) {
			expect(await answer(guess)).toBe(wrong);
		}
		// "a" is in the password's name and the host. What is in the password doesn't count.
		fs.writeFileSync(join(site, ".env"), "PASSWORD=zebra-1z\nz=1\n");
		expect(await answer("z")).toBe("[object Object]");
	});

	it("stays quick in a file full of secrets", async () => {
		fs.writeFileSync(join(site, ".env"), "PASSWORD=a1b2c3aaaaaaaaaaaaa\n".repeat(7000));
		const started = performance.now();
		await expect(plan("a", "x")).rejects.toThrow("isn't in");
		expect(performance.now() - started).toBeLessThan(5000);
	});

	it("can't uncover a secret, add one, or write a marker", async () => {
		await expect(plan("DB_PASSWORD=", "NOTE=")).rejects.toThrow("how one is recognized");
		await expect(plan("DB_PASSWORD", "NOTE")).rejects.toThrow("how one is recognized");
		await expect(plan("PORT=1", "API_TOKEN=abcdef123456")).rejects.toThrow("looks like a secret");
		await expect(plan("PORT=1", "[hidden: looks like a password]")).rejects.toThrow("Leave out");
		await expect(plan("[hidden: looks like a password]", "x")).rejects.toThrow("Leave out");
	});

	it("doesn't run once anything else in the file changed", async () => {
		const operation = edit("PORT=1", "PORT=2");
		const planned = planOf(await files["file.edit"].plan(operation, context));
		fs.appendFileSync(join(site, ".env"), "# more\n");
		await expect(files["file.edit"].run(operation, planned, context)).rejects.toThrow(Refusal);
		expect(now()).toBe(`${env}# more\n`);
	});
});

describe("what is refused", () => {
	it("paths outside the folders, however they are spelled (test 13)", async () => {
		for (const path of [
			`${site}/../outside/secret`,
			`${site}/./secret`,
			`${site}//secret`,
			`${site}-other/file`,
			join(outside, "secret"),
			"/etc/hostname",
			"/",
			`${site}/a\0b`,
			`${site}/a\nb`,
		]) {
			await expectAllRefused(path);
		}
	});

	it("says which folders are open, or that none are", async () => {
		await expect(read("/etc/hostname")).rejects.toThrow(`Those are: ${site}`);
		context.settings.folders = [];
		await expect(read(join(site, "a"))).rejects.toThrow("no folder at all");
	});

	it("links to files and folders, anywhere on the path (test 13)", async () => {
		fs.symlinkSync(join(outside, "secret"), join(site, "file-link"));
		fs.symlinkSync(outside, join(site, "folder-link"));
		fs.symlinkSync(join(outside, "not-there"), join(site, "dangling"));
		await expectAllRefused(join(site, "file-link"));
		await expectAllRefused(join(site, "folder-link"));
		await expectAllRefused(join(site, "folder-link/secret"));
		await expectAllRefused(join(site, "dangling"));

		fs.symlinkSync(site, join(base, "site-link"));
		fs.writeFileSync(join(site, "a"), "x");
		context.settings.folders = [join(base, "site-link")];
		await expectAllRefused(join(base, "site-link/a"));
	});

	it("hard links (test 13)", async () => {
		fs.linkSync(join(outside, "secret"), join(site, "hard"));
		await expectAllRefused(join(site, "hard"));
	});

	it("folders, pipes and devices as files", async () => {
		fs.mkdirSync(join(site, "folder"));
		await expect(read(join(site, "folder"))).rejects.toThrow("not a plain file");
		const { execFileSync } = await import("node:child_process");
		execFileSync("mkfifo", [join(site, "pipe")]);
		await expectAllRefused(join(site, "pipe"));
	});

	it("the connector's own files, even inside an allowed folder", async () => {
		context.settings.folders = [base];
		fs.writeFileSync(join(base, "state/journal"), "x");
		await expectAllRefused(join(base, "state/journal"));
		await expectAllRefused(join(base, "state"));
	});

	it("folders that others can write in", async () => {
		const path = join(site, "a");
		fs.writeFileSync(path, "one");
		for (const mode of [0o777, 0o775, 0o1777]) {
			fs.chmodSync(site, mode);
			await expectAllRefused(path);
		}
		fs.chmodSync(site, 0o755);
		fs.chmodSync(base, 0o777);
		await expectAllRefused(path);
		fs.chmodSync(base, 0o755);

		// Below an allowed folder, such a place can be looked at but not changed.
		const uploads = join(site, "uploads");
		fs.mkdirSync(uploads);
		fs.chmodSync(uploads, 0o777);
		fs.writeFileSync(join(uploads, "a"), "one");
		expect(textOf(await read(join(uploads, "a")))).toBe("one");
		await expect(doWrite(join(uploads, "a"), "two")).rejects.toThrow("Others than root");
		await expect(doDelete(join(uploads, "a"))).rejects.toThrow("Others than root");
	});

	it.runIf(isRoot)("folders that belong to somebody else", async () => {
		fs.writeFileSync(join(site, "a"), "one");
		fs.chownSync(site, 1234, 1234);
		await expectAllRefused(join(site, "a"));
	});

	it("everything under a folder open to all, unless a test says otherwise", async () => {
		files = fileExecutors();
		fs.writeFileSync(join(site, "a"), "one");
		await expect(read(join(site, "a"))).rejects.toThrow(Refusal);
	});

	it("large files, files that aren't text, and setuid programs", async () => {
		const path = join(site, "a");
		fs.writeFileSync(path, "x".repeat(MAX_FILE));
		await files["file.delete"].plan(remove(path), context);
		fs.appendFileSync(path, "x");
		await expect(doWrite(path, "small")).rejects.toThrow("larger than 200 KB");
		await expect(doWrite(join(site, "b"), "é".repeat(MAX_FILE / 2 + 1))).rejects.toThrow("200 KB");
		for (const bytes of [Buffer.from([0xff, 0xfe, 65]), Buffer.from("a\0b")]) {
			fs.writeFileSync(path, bytes);
			await expect(doDelete(path)).rejects.toThrow("not text");
		}
		await expect(doWrite(join(site, "b"), "a\0b")).rejects.toThrow("Only text");
		await expect(doWrite(join(site, "b"), "\ud800")).rejects.toThrow("Only text");
		fs.writeFileSync(path, "x");
		fs.chmodSync(path, 0o4755);
		await expect(doWrite(path, "y")).rejects.toThrow("setuid");
	});

	it("deleting nothing, and writing what is already there", async () => {
		await expect(doDelete(join(site, "none"))).rejects.toThrow("There is no file");
		fs.writeFileSync(join(site, "a"), "one");
		await expect(doWrite(join(site, "a"), "one")).rejects.toThrow("already says");
		await expect(doWrite(join(site, "none/a"), "one")).rejects.toThrow("There is no folder");
	});
});

describe("a folder swapped for a link between check and use (test 13)", () => {
	it("is noticed after the restore point is saved", async () => {
		const folder = join(site, "conf");
		const path = join(folder, "secret");
		for (const change of ["write", "delete"] as const) {
			fs.mkdirSync(folder);
			// The same text as outside, so only the link itself can give it away.
			fs.writeFileSync(path, "OUTSIDE");
			context.restorePoints.save = async () => {
				fs.renameSync(folder, join(site, `moved-${change}`));
				fs.symlinkSync(outside, folder);
			};
			const done = change === "write" ? doWrite(path, "HACKED") : doDelete(path);
			await expect(done).rejects.toThrow("is a link");
			expect(fs.readdirSync(outside)).toEqual(["secret"]);
			expect(fs.readFileSync(join(outside, "secret"), "utf8")).toBe("OUTSIDE");
			expect(fs.readFileSync(join(site, `moved-${change}/secret`), "utf8")).toBe("OUTSIDE");
			fs.unlinkSync(folder);
		}
	});

	it("never leads outside while another program keeps swapping", async () => {
		const folder = join(site, "conf");
		fs.mkdirSync(folder);
		fs.writeFileSync(join(folder, "secret"), "INSIDE");
		fs.symlinkSync(outside, join(site, "link"));
		// Swaps in the link, then the folder, as fast as it can, until it is stopped.
		const script = `
			const fs = require("node:fs");
			const [site] = process.argv.slice(1);
			console.log("ready");
			for (;;) {
				fs.renameSync(site + "/conf", site + "/kept");
				fs.renameSync(site + "/link", site + "/conf");
				fs.renameSync(site + "/conf", site + "/link");
				fs.renameSync(site + "/kept", site + "/conf");
			}`;
		const swapper: ChildProcess = spawn(process.execPath, ["-e", script, site], {
			stdio: ["ignore", "pipe", "inherit"],
		});
		const gone = new Promise((resolve) => swapper.once("exit", resolve));
		const seen = { inside: 0, refused: 0, written: 0 };
		try {
			await new Promise((resolve) => swapper.stdout?.once("data", resolve));
			const path = join(folder, "secret");
			for (let i = 0; i < 3000; i++) {
				try {
					expect(textOf(await read(path))).toMatch(/^INSIDE/);
					seen.inside++;
				} catch (error) {
					if (!(error instanceof Refusal)) throw error;
					seen.refused++;
				}
				try {
					await doWrite(path, `INSIDE ${randomBytes(4).toString("hex")}`);
					seen.written++;
				} catch (error) {
					if (!(error instanceof Refusal)) throw error;
				}
			}
		} finally {
			swapper.kill("SIGKILL");
			await gone;
		}
		expect(fs.readdirSync(outside)).toEqual(["secret"]);
		expect(fs.readFileSync(join(outside, "secret"), "utf8")).toBe("OUTSIDE");
		// Proof that the race really took place.
		expect(seen.inside).toBeGreaterThan(0);
		expect(seen.refused).toBeGreaterThan(0);
		expect(seen.written).toBeGreaterThan(0);
	});
});

describe("looking", () => {
	it("lists a folder without following links, and defuses names", async () => {
		fs.writeFileSync(join(site, "b\n\u001b[2Jx"), "123");
		fs.mkdirSync(join(site, "a"));
		fs.symlinkSync(outside, join(site, "c"));
		const output = await files["file.list"]({ kind: "file.list", path: site }, context);
		if (output.type !== "rows") throw new Error("Expected rows");
		expect(output.rows.map((row) => row.slice(0, 2))).toEqual([
			["a", "folder"],
			["b\\u{a}\\u{1b}[2Jx", "file"],
			["c", "link"],
		]);
		expect(output.rows[1]?.[2]).toBe("3");
		expect(output.truncated).toBe(false);
	});

	it("stops a long list at 1,000", async () => {
		for (let i = 0; i < 1001; i++) fs.writeFileSync(join(site, `f${i}`), "");
		const output = await files["file.list"]({ kind: "file.list", path: site }, context);
		expect(output).toMatchObject({ truncated: true });
		expect(output.type === "rows" && output.rows.length).toBe(1000);
	});

	it("reads parts as whole lines, from either end", async () => {
		const path = join(site, "log");
		fs.writeFileSync(path, "first é\nsecond\nthird\n");
		expect(await read(path)).toEqual({
			type: "text",
			text: "first é\nsecond\nthird\n",
			truncated: false,
			hidden: 0,
		});
		expect(await read(path, 0, 3)).toMatchObject({ text: "first é\n", truncated: true });
		expect(await read(path, 12, 2)).toMatchObject({ text: "second\n", truncated: true });
		expect(await read(path, -3)).toMatchObject({ text: "third\n", truncated: true });
		expect(await read(path, -9999)).toMatchObject({ truncated: false });
		expect(await read(path, 9999)).toMatchObject({ truncated: true });
		fs.writeFileSync(path, "");
		expect(await read(path, -5)).toMatchObject({ text: "", truncated: false });
		fs.writeFileSync(path, "a\0b");
		await expect(read(path)).rejects.toThrow("not text");
	});

	it("takes a slash at the end as the same path, as the rules do", async () => {
		fs.writeFileSync(join(site, "a"), "x");
		const output = await files["file.list"]({ kind: "file.list", path: `${site}/` }, context);
		expect(output.type === "rows" && output.rows.length).toBe(1);
		const draft = await files["file.write"].plan(write(`${site}/b/`, "x"), context);
		expect(draft.preview).toMatchObject({ path: join(site, "b") });
	});

	it("hides a secret however a read is cut", async () => {
		// Put together here, so that scanners don't take them for real ones.
		const body = "FAKEfake".repeat(8);
		const block = `-----${"BEGIN"} PRIVATE KEY-----\n${`${body}\n`.repeat(20)}-----${"END"} PRIVATE KEY-----\n`;
		const token = `gh${"p"}_${"FAKE1234".repeat(5)}`;
		const path = join(site, "key");
		fs.writeFileSync(path, `x\n${block}y\n`);
		for (let offset = 0; offset < block.length; offset += 37) {
			expect(textOf(await read(path, offset, 100))).not.toContain("FAKE");
		}
		// One line that is too long to be shown whole.
		fs.writeFileSync(path, `${"a ".repeat(20_000)}${token}${" b".repeat(20_000)}`);
		for (let offset = 39_990; offset < 40_050; offset++) {
			for (const length of [5, 20, 100]) {
				expect(textOf(await read(path, offset, length))).not.toMatch(/FAKE|1234/);
			}
		}
		expect(await read(path, 40_010, 5)).toMatchObject({ hidden: 1 });
	});

	it("doesn't tell whether a whole file was guessed right, secret included", async () => {
		const path = join(site, ".env");
		fs.writeFileSync(path, "PASSWORD=correct-horse-9\n");
		const guess = async (password: string) => {
			const { summary } = await files["file.write"].plan(
				write(path, `PASSWORD=${password}\n`),
				context,
			);
			return summary;
		};
		expect(await guess("correct-horse-9")).toBe(await guess("wrong-horse-9"));
	});

	it("doesn't let a hidden part be written back over the secret", async () => {
		const path = join(site, ".env");
		fs.writeFileSync(path, "PORT=1\nPASSWORD=correct-horse-9\n");
		const text = textOf(await read(path));
		expect(text).toContain("[hidden: looks like a password]");
		await expect(doWrite(path, text.replace("1", "2"))).rejects.toThrow("replace the secret");
	});

	it("doesn't cut a character in half in a file without lines", async () => {
		const path = join(site, "long");
		fs.writeFileSync(path, "é".repeat(50_000));
		for (const offset of [30_000, 30_001]) {
			const text = textOf(await read(path, offset, 1001));
			expect(text).toMatch(/^é+$/);
		}
	});
});
