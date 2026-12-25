// Two computers and a chat, with the cloud between them.

import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { type Browser, codeOf, person, signed, type World, world } from "./world.ts";

let at: World;
let folder: string;
let browser: Browser;
beforeAll(async () => {
	at = await world();
	browser = await person(at, "ann");
	folder = mkdtempSync(join(tmpdir(), "crosstie-sync-"));
});
afterAll(async () => {
	await at?.close();
	rmSync(folder, { recursive: true, force: true });
});

const cli = join(import.meta.dirname, "../../src/cli.ts");
type Said = { code: number; out: string; err: string };
/** A computer with a clone of the project's repository. */
function computer(name: string, clone = "web") {
	const [home, repo] = [join(folder, name, "home"), join(folder, name, clone)];
	mkdirSync(repo, { recursive: true });
	const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
	git("init", "-q", "-b", "main");
	git("config", "user.email", "test@example.com");
	git("config", "user.name", "Test");
	git("remote", "add", "origin", `https://example.com/acme/${clone}.git`);
	writeFileSync(join(repo, "a.ts"), "export const port = 1;\n");
	git("add", ".");
	const when = "2026-01-01T00:00:00Z";
	execFileSync("git", ["commit", "-qm", "one"], {
		cwd: repo,
		env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when },
	});
	return (...args: string[]) => run(name, home, repo, args);
}
/** Connects it with a code from the person's page. */
const connect = async (one: ReturnType<typeof computer>) =>
	one("cloud", at.url, `code:${await codeOf(browser)}`);
function run(name: string, home: string, cwd: string, all: string[]) {
	const code = all.find((arg) => arg.startsWith("code:"))?.slice(5);
	const args = all.filter((arg) => !arg.startsWith("code:"));
	return new Promise<Said>((resolve) => {
		const env = {
			...process.env,
			CROSSTIE_HOME: home,
			CROSSTIE_AGENT: name,
			...(code && { CROSSTIE_CODE: code }),
		};
		execFile(process.execPath, [cli, ...args], { cwd, env }, (error, out, err) =>
			resolve({ code: error ? Number(error.code) : 0, out, err }),
		);
	});
}

test("computers and chats see one truth, and only one of them can settle a subject", async () => {
	const [mac, pc] = [computer("mac"), computer("pc")];
	expect((await mac("share")).err).toContain("isn't connected to the cloud yet");
	expect((await connect(mac)).code).toBe(0);
	await mac("decide", "pricing.trial", "The trial lasts 14 days.", "--value", "14");
	await mac("remember", "The port is 1.", "--kind", "fact", "--tie", "a.ts#port");
	expect((await mac("share")).out).toContain("web is shared.");

	const { call } = await signed(at, "claude", "ann");
	const told = (await call("ask")).text;
	expect(told).toContain("14 days");
	expect((await call("ask", { question: "which port" })).text).toContain("port is 1");

	// Another project that is called the same isn't mixed in by accident.
	await connect(pc);
	await pc("decide", "pricing.seat", "A seat costs $9.");
	expect((await pc("share")).err).toContain("crosstie share");
	expect((await pc("share", "web")).code).toBe(0);
	const prices = (await pc("ask", "pricing")).out;
	expect(prices).toContain("14 days");
	expect(prices).toContain("$9");
	// It is about code that is on this computer as well.
	expect((await pc("log")).out).toMatch(/holds\s+fact\s+The port is 1/);

	const id = /\b[a-z2-7]{8}\b/.exec((await call("ask", { question: "pricing.trial" })).text)![0];
	const race = await Promise.all([
		call("decide", {
			subject: "pricing.trial",
			answer: "The trial lasts 30 days.",
			why: "x",
			replaces: [id],
		}),
		mac("decide", "pricing.trial", "The trial lasts 7 days.", "--replaces", id).then(({ code }) => ({
			wrong: code !== 0,
		})),
		pc("decide", "pricing.trial", "The trial lasts 21 days.", "--replaces", id).then(({ code }) => ({
			wrong: code !== 0,
		})),
	]);
	expect(race.filter(({ wrong }) => !wrong)).toHaveLength(1);
	const answers = await Promise.all([mac("ask", "pricing.trial"), pc("ask", "pricing.trial")]);
	const days = answers.map(({ out }) => /lasts \d+ days/.exec(out)![0]);
	expect(
		new Set([...days, /lasts \d+ days/.exec((await call("ask", { question: "pricing.trial" })).text)![0]])
			.size,
	).toBe(1);
});

test("without the cloud, a computer goes on with what it has, and catches up", async () => {
	const mac = computer("mac2", "app");
	await connect(mac);
	await mac("decide", "a.one", "One is settled.");
	await mac("share");
	await at.stop();
	const asked = await mac("ask", "a.one");
	expect(asked.out).toContain("One is settled.");
	expect(asked.err).toContain("can't be reached");
	const refused = await mac("decide", "a.two", "Two is settled.");
	expect(refused.code).toBe(2);
	expect(refused.err).toContain("Nothing was written");
	expect((await mac("remember", "The port is one.", "--kind", "fact", "--tie", "a.ts#port")).code).toBe(0);
	await at.restart();
	expect((await mac("ask")).err).toBe("");
	const { call } = await signed(at, "claude", "ann");
	expect((await call("ask", { project: "app", question: "which port" })).text).toContain("The port is one.");
});

test("a code connects one computer, and one that is disconnected gets nothing more but keeps what it has", async () => {
	const [pc, other] = [computer("pc3", "gone"), computer("pc4", "gone")];
	const code = `code:${await codeOf(browser)}`;
	expect((await pc("cloud", at.url, "code:wrong")).code).toBe(2);
	expect((await pc("cloud", at.url, code)).code).toBe(0);
	expect((await other("cloud", at.url, code)).err).toContain("isn't right, or too old");
	await pc("decide", "b.one", "The colour is green.");
	await pc("share");
	const { html } = await browser.go("/connected");
	const listed = html.split("<h2>Computers</h2>")[1]!.split("<h2>Browsers</h2>")[0]!;
	for (const [, id] of listed.matchAll(/name="id" value="(\d+)"/g))
		await browser.go("/disconnect", { kind: "pass", id: id! });
	const after = await pc("ask", "b.one");
	expect(after.out).toContain("The colour is green.");
	expect(after.err).toContain("doesn't know this computer any more");
	expect((await pc("unshare")).code).toBe(0);
	expect((await pc("ask")).err).toBe("");
	expect((await pc("decide", "b.two", "The shape is round.")).code).toBe(0);
});

test("from a computer to the cloud and to another computer, everything comes along", async () => {
	const from = computer("old", "moving");
	await from("decide", "a.one", "One is settled.", "--why", "It had to be.");
	await from(
		"decide",
		"a.one",
		"One is settled again.",
		"--replaces",
		/\b[a-z2-7]{8}\b/.exec((await from("ask", "a.one")).out)![0],
	);
	await from("question", "a.two", "What about two?");
	await from("remember", "The port is one.", "--kind", "fact", "--tie", "a.ts#port");
	await connect(from);
	await from("share");
	// As a file, for someone who only has a browser and a new computer.
	const { html: lines } = await browser.go("/download?project=moving");
	const sorted = (text: string) => text.trim().split("\n").sort();
	const mine = sorted((await from("export")).out);
	expect(mine.length).toBe(4);
	expect(sorted(lines)).toEqual(mine);
	const to = computer("new", "moving");
	writeFileSync(join(folder, "moving.jsonl"), lines);
	expect((await to("import", join(folder, "moving.jsonl"))).out).toContain("Got 4 events");
	expect(sorted((await to("export")).out)).toEqual(mine);
	expect((await to("ask")).out).toContain("One is settled again.");
});

test("when nobody pays any more, a computer hears why, and goes on by itself", async () => {
	const pc = computer("pc5", "unpaid");
	await connect(pc);
	await pc("decide", "a.one", "One is settled.");
	await pc("share");
	at.outside.subscriptions.set("ann", "canceled");
	await at.dayAfter();
	const refused = await pc("decide", "a.two", "Two is settled.");
	expect(refused.code).toBe(2);
	expect(refused.err).toContain("isn't paid for");
	expect((await pc("unshare")).code).toBe(0);
	expect((await pc("decide", "a.two", "Two is settled.")).code).toBe(0);
	expect((await pc("ask")).out).toContain("One is settled.");
});
