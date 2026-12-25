// Two computers and a chat, with one host between them.

import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { claude, KEY, type World, world } from "./world.ts";

let at: World;
let folder: string;
beforeAll(async () => {
	at = await world();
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
	return (...args: string[]) =>
		new Promise<Said>((resolve) => {
			const env = { ...process.env, CROSSTIE_HOME: home, CROSSTIE_KEY: KEY, CROSSTIE_AGENT: name };
			execFile(process.execPath, [cli, ...args], { cwd: repo, env }, (error, out, err) =>
				resolve({ code: error ? Number(error.code) : 0, out, err }),
			);
		});
}

test("computers and chats see one truth, and only one of them can settle a subject", async () => {
	const [mac, pc] = [computer("mac"), computer("pc")];
	expect((await mac("share")).err).toContain("isn't connected to a host yet");
	expect((await mac("host", at.url)).code).toBe(0);
	await mac("decide", "pricing.trial", "The trial lasts 14 days.", "--value", "14");
	await mac("remember", "The port is 1.", "--kind", "fact", "--tie", "a.ts#port");
	expect((await mac("share")).out).toContain("web is shared.");

	const { call } = await claude(at.url);
	const told = (await call("ask")).text;
	expect(told).toContain("14 days");
	expect((await call("ask", { question: "which port" })).text).toContain("port is 1");

	// Another project that is called the same isn't mixed in by accident.
	await pc("host", at.url);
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

test("without the host, a computer goes on with what it has, and catches up", async () => {
	const mac = computer("mac2", "app");
	await mac("host", at.url);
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
	const { call } = await claude(at.url);
	expect((await call("ask", { project: "app", question: "which port" })).text).toContain("The port is one.");
});

test("a computer that was taken off the list gets nothing more, and a wrong key connects none", async () => {
	const pc = computer("pc3", "gone");
	const wrong = await new Promise<Said>((resolve) =>
		execFile(
			process.execPath,
			[cli, "host", at.url],
			{ env: { ...process.env, CROSSTIE_HOME: join(folder, "x"), CROSSTIE_KEY: "wrong" } },
			(error, out, err) => resolve({ code: Number(error?.code), out, err }),
		),
	);
	expect(wrong.code).toBe(2);
	await pc("host", at.url);
	await pc("decide", "b.one", "The colour is green.");
	await pc("share");
	const signed = await fetch(`${at.url}/signin`, {
		method: "POST",
		redirect: "manual",
		headers: { origin: at.url },
		body: new URLSearchParams({ key: KEY }),
	});
	const cookie = signed.headers.get("set-cookie")!.split(";")[0]!;
	const list = await (await fetch(`${at.url}/connected`, { headers: { cookie } })).text();
	for (const [, id] of list.matchAll(
		/name="kind" value="pass"><input type="hidden" name="id" value="(\d+)"/g,
	))
		await fetch(`${at.url}/connected`, {
			method: "POST",
			redirect: "manual",
			headers: { cookie, origin: at.url },
			body: new URLSearchParams({ kind: "pass", id: id! }),
		});
	const after = await pc("ask", "b.one");
	expect(after.out).toContain("The colour is green.");
	expect(after.err).toContain("doesn't know this computer any more");
	expect((await pc("unshare")).code).toBe(0);
	expect((await pc("ask")).err).toBe("");
	expect((await pc("decide", "b.two", "The shape is round.")).code).toBe(0);
});
