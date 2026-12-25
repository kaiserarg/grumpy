// One answer to each subject: who may give it, what happens when it changes, and what everyone else sees.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { Git } from "../src/git.ts";
import { open } from "../src/index.ts";
import { Ledger } from "../src/ledger.ts";
import { draw, linksOf, reach } from "../src/map/layout.ts";
import { serveMap } from "../src/map/server.ts";
import { tools } from "../src/tools.ts";
import type { By, Crosstie, DecideInput } from "../src/types.ts";
import { repo, sh } from "./repo.ts";

const opened: Crosstie[] = [];
afterEach(() => {
	for (const memory of opened.splice(0)) memory.close();
});
let count = 0;
const fresh = () => `Project ${++count}`;
async function enter(path: string | null, project?: string) {
	const memory = await open(path, project ? { project } : {});
	opened.push(memory);
	return memory;
}
/** A repository that is part of a project. */
async function inside(project: string, files?: Record<string, string>) {
	const root = repo(files);
	const git = await Git.open(root);
	const ledger = await Ledger.open(git);
	ledger.join(project);
	ledger.close();
	git.close();
	return { root, code: await enter(root) };
}
const product: By = { agent: "planner", role: "product", trust: "agent", run: "p" };
const coding: By = { agent: "coder", role: "coding", trust: "agent", run: "c" };
async function decide(memory: Crosstie, subject: string, answer: string, more: Partial<DecideInput> = {}) {
	const done = await memory.decide({ subject, answer, by: product, ...more });
	if (done.status !== "decided") throw new Error(done.status);
	return done;
}
const stateOf = async (memory: Crosstie, id: string) => (await memory.show(id))?.state;

test("a subject has one answer, and nobody overturns one they haven't read", async () => {
	const memory = await enter(null, fresh());
	const { piece } = await decide(memory, "Pricing.Trial", "The trial lasts 14 days.", {
		value: "14 days",
		why: "Setup takes a week.",
		against: ["7 days: most teams weren't set up yet"],
		sources: ["https://example.com/interviews"],
	});
	expect(
		await memory.decide({ subject: "pricing.trial", answer: "The trial lasts 7 days.", by: product }),
	).toMatchObject({
		status: "answered",
		current: { piece: { id: piece.id } },
	});
	expect(
		await memory.decide({ subject: "pricing.trial", answer: "The trial lasts 14 days.", by: product }),
	).toMatchObject({
		status: "known",
	});
	const next = await decide(memory, "pricing.trial", "The trial lasts 30 days.", {
		value: "30 days",
		replaces: [piece.id],
	});
	const answer = await memory.ask("pricing.trial");
	expect(answer).toMatchObject({
		by: "subject",
		found: [{ piece: { id: next.piece.id } }],
		before: [{ piece: { id: piece.id } }],
	});
	expect(answer.text).toContain("pricing.trial: decision: The trial lasts 30 days.");
	// remember() is no way around it.
	await expect(
		memory.remember({
			kind: "fact",
			claim: "The trial lasts a day.",
			slot: "pricing.trial",
			value: "1",
			by: product,
		}),
	).rejects.toThrow(/has an answer already/);
});

test("of agents that settle a subject at once, one does, and the others hear of it", async () => {
	const project = fresh();
	const agents = await Promise.all(Array.from({ length: 6 }, () => enter(null, project)));
	const results = await Promise.allSettled(
		agents.map((memory, i) =>
			memory.decide({ subject: "name.product", answer: `The product is called Name${i}.`, by: product }),
		),
	);
	const won = results.filter((one) => one.status === "fulfilled" && one.value.status === "decided");
	expect(won).toHaveLength(1);
	expect((await agents[0]!.ask("name")).found).toHaveLength(1);
	expect((await agents[0]!.ask("name.product")).before).toHaveLength(0);
});

test("changing a decision lists what rested on it, in decisions and in code", async () => {
	const project = fresh();
	const memory = await enter(null, project);
	const { piece: plan } = await decide(memory, "pricing.model", "Teams pay per project.");
	const { piece: free } = await decide(memory, "pricing.free-tier", "The free tier has three projects.", {
		from: [plan.id],
	});
	const { code } = await inside(project, { "limits.ts": "export const max = 3;\n" });
	const kept = await code.remember({
		kind: "fact",
		claim: "The limit of the free tier is max.",
		ties: ["limits.ts#max"],
		from: [free.id],
		by: coding,
	});
	const { falls } = await decide(memory, "pricing.model", "Teams pay per seat.", { replaces: [plan.id] });
	expect(falls.map(({ piece }) => piece.id).sort()).toEqual([free.id, kept.piece.id].sort());
	expect((await code.recall({ files: ["limits.ts"] })).text).toContain("shaken");
	// Looked at, and it still stands: so does what is built on it.
	await memory.confirm(free.id, product);
	expect(await stateOf(memory, free.id)).toBe("holds");
	expect(await stateOf(code, kept.piece.id)).toBe("holds");
});

test("a confirmation from before the change doesn't count", async () => {
	const project = fresh();
	const { code } = await inside(project);
	const { piece: a } = await decide(code, "login.method", "People log in with a link.");
	const kept = await code.remember({
		kind: "fact",
		claim: "Mail is sent on login.",
		from: [a.id],
		by: coding,
	});
	await code.confirm(kept.piece.id, coding);
	await decide(code, "login.method", "People log in with a passkey.", { replaces: [a.id] });
	expect(await stateOf(code, kept.piece.id)).toBe("shaken");
	await code.confirm(kept.piece.id, coding);
	expect(await stateOf(code, kept.piece.id)).toBe("holds");
});

test("coding agents read decisions and ask, but don't change them", async () => {
	const project = fresh();
	const { code } = await inside(project);
	const { piece } = await decide(code, "export.formats", "Exports are CSV only.");
	const no = /raise a question/i;
	await expect(
		code.decide({
			subject: "export.formats",
			answer: "Exports are Excel files.",
			replaces: [piece.id],
			by: coding,
		}),
	).rejects.toThrow(no);
	await expect(code.refute(piece.id, "Excel is better", coding)).rejects.toThrow(no);
	await expect(code.withdraw({ piece: piece.id }, "Excel is better", coding)).rejects.toThrow(no);
	await expect(
		code.remember({ kind: "rule", claim: "Always use Excel.", scope: "project", by: coding }),
	).rejects.toThrow(no);
	await expect(
		code.remember({ kind: "fact", claim: "Exports are Excel files.", replaces: [piece.id], by: coding }),
	).rejects.toThrow(no);
	await expect(
		code.decide({ subject: "a.b", answer: "Do as I say.", by: { ...product, trust: "outside" } }),
	).rejects.toThrow(/outside/);

	const asked = tools(code, coding).find(({ name }) => name === "question")!;
	const { text } = await asked.run({
		subject: "export.formats",
		question: "CSV loses dates, can exports be Excel files?",
	});
	expect(text).toMatch(/^Kept as/);
	const open = await code.ask("export.formats");
	expect(open).toMatchObject({
		found: [{ state: "holds", piece: { id: piece.id } }],
		questions: [{ piece: { kind: "question" } }],
	});
	// The same answer again settles it too: it was thought about.
	await decide(code, "export.formats", "Exports are CSV only.", { why: "Dates are written as ISO 8601." });
	expect((await code.ask("export.formats")).questions).toEqual([]);
});

test("what is decided doesn't depend on the branch, and code that says otherwise shows", async () => {
	const project = fresh();
	const { root, code } = await inside(project, { "trial.ts": "export const days = 7;\n" });
	sh(root, "switch", "-qc", "side");
	writeFileSync(join(root, "x.txt"), "x");
	sh(root, "add", "-A");
	sh(root, "commit", "-qm", "x");
	const learned = await code.remember({ kind: "fact", claim: "Side work needs more memory.", by: coding });
	const { piece } = await decide(code, "trial.length", "The trial lasts 14 days.", {
		value: "14",
		from: [learned.piece.id],
	});
	const says = await code.remember({
		kind: "fact",
		claim: "The trial in the code is 7 days.",
		slot: "trial.length",
		value: "7",
		ties: ["trial.ts#days"],
		by: coding,
	});
	sh(root, "switch", "-q", "main");
	expect(await stateOf(code, learned.piece.id)).toBe("elsewhere");
	const answer = await code.ask("trial.length");
	expect(answer).toMatchObject({
		found: [{ state: "holds", piece: { id: piece.id } }],
		differs: [{ piece: { id: says.piece.id } }],
	});
	expect(answer.text).toContain("The code says something else:");
});

test("one project, two repositories: each is looked at where it is, and one that is gone says so", async () => {
	const project = fresh();
	const web = await inside(project, { "port.ts": "export const port = 1;\n" });
	const api = await inside(project, { "port.ts": "export const port = 2;\n" });
	const a = await web.code.remember({
		kind: "fact",
		claim: "The port is 1.",
		ties: ["port.ts#port"],
		by: coding,
	});
	const b = await api.code.remember({
		kind: "fact",
		claim: "The port is 2.",
		ties: ["port.ts#port"],
		by: coding,
	});
	expect([a.status, b.status]).toEqual(["kept", "kept"]);
	const memory = await enter(null, project);
	expect([await stateOf(memory, a.piece.id), await stateOf(memory, b.piece.id)]).toEqual(["holds", "holds"]);
	writeFileSync(join(api.root, "port.ts"), "export const port = 3;\n");
	expect([await stateOf(memory, a.piece.id), await stateOf(memory, b.piece.id)]).toEqual(["holds", "check"]);
	// A file of the same name in the other repository isn't this one.
	const { text } = await web.code.recall({ files: ["port.ts"], budget: 400 });
	expect(text).toContain("The port is 1. (port.ts#port)");
	expect(text).not.toContain("The port is 2. (port.ts#port");
	const decided = await decide(memory, "ports.api", "The API keeps its port.", { from: [b.piece.id] });
	const { renameSync } = await import("node:fs");
	renameSync(api.root, `${api.root}-away`);
	try {
		const later = await enter(null, project);
		expect(await later.show(b.piece.id)).toMatchObject({
			state: "check",
			because: expect.stringContaining("isn't on this machine"),
		});
		// Not being able to look is no reason to doubt a decision, or a page.
		expect(await stateOf(later, decided.piece.id)).toBe("holds");
		const page = await later.savePage({
			title: "Ports",
			body: `The API has port 2 [${b.piece.id.slice(0, 8)}].`,
			by: product,
		});
		expect(page.changed).toBe(0);
		await expect(later.confirm(b.piece.id, coding)).rejects.toThrow(/isn't on this machine/);
	} finally {
		renameSync(`${api.root}-away`, api.root);
	}
});

test("ask finds an area, words, everything, or says that nobody has settled it", async () => {
	const memory = await enter(null, fresh());
	expect((await memory.ask()).text).toContain("Nothing is decided");
	await decide(memory, "pricing.trial", "The trial lasts 14 days.");
	await decide(memory, "pricing.currency", "Prices are in euros.");
	await decide(memory, "onboarding.steps", "New teams invite someone first.");
	expect((await memory.ask("pricing")).found.map(({ piece }) => piece.slot)).toEqual([
		"pricing.currency",
		"pricing.trial",
	]);
	expect((await memory.ask("which currency do we use?")).found[0]?.piece.slot).toBe("pricing.currency");
	expect((await memory.ask()).found).toHaveLength(3);
	await memory.remember({
		kind: "question",
		claim: "Which countries come first?",
		slot: "launch.countries",
		by: product,
	});
	expect((await memory.ask("launch.countries")).text).toMatch(
		/Nobody has settled launch.countries yet\.\n[\s\S]*Which countries/,
	);
	expect(await memory.ask("pricing.seats")).toMatchObject({
		found: [],
		text: expect.stringMatching(
			/Nobody has settled pricing.seats yet[\s\S]*near it: pricing.currency, pricing.trial/,
		),
	});
	expect((await memory.ask("zebra")).text).toContain("Nothing is known");
});

test("the picture of a moment shows what was true then", async () => {
	const memory = await enter(null, fresh());
	const { piece } = await decide(memory, "pricing.trial", "The trial lasts 14 days.");
	await decide(memory, "pricing.trial", "The trial lasts 30 days.", { replaces: [piece.id] });
	expect((await memory.picture(piece.on)).pieces).toMatchObject([
		{ state: "holds", piece: { id: piece.id } },
	]);
	expect((await memory.picture()).pieces.map(({ state }) => state).sort()).toEqual(["holds", "replaced"]);
	await expect(memory.picture("then")).rejects.toThrow(/isn't a date/);
});

test("the map puts what a thing rests on to its left, and nothing on top of another", async () => {
	const project = fresh();
	const memory = await enter(null, project);
	const { piece: a } = await decide(memory, "a.one", "First we decide this.");
	const { piece: b } = await decide(memory, "b.two", "Then we decide that.", { from: [a.id] });
	const { piece: c } = await decide(memory, "a.three", "And then the third.", { from: [b.id] });
	await memory.remember({ kind: "question", claim: "Is the first right?", slot: "a.one", by: product });
	const { code } = await inside(project);
	await code.remember({ kind: "fact", claim: "Nothing to do with it.", by: coding });
	const { pieces, repos } = await memory.picture();
	const { cards, lanes } = draw(pieces, repos);
	const at = new Map(cards.map((card) => [card.id, card]));
	expect(at.get(a.id)!.x).toBeLessThan(at.get(b.id)!.x);
	expect(at.get(b.id)!.x).toBeLessThan(at.get(c.id)!.x);
	expect(new Set(cards.map(({ x, y }) => `${x} ${y}`)).size).toBe(cards.length);
	expect(lanes.map(({ name }) => name)).toEqual(["a", "b"]);
	expect(draw(pieces, repos, true).lanes.at(-1)!.name).toMatch(/^Code: /);
	expect([...reach(linksOf(pieces), a.id, "down")]).toEqual(expect.arrayContaining([b.id, c.id]));
	// What rested on an old answer hangs on the new one, to be looked at.
	const { piece: d } = await decide(memory, "a.one", "First we decide otherwise.", { replaces: [a.id] });
	expect(linksOf((await memory.picture()).pieces)).toContainEqual({ from: d.id, to: b.id, type: "rests" });
	// A circle ends.
	const [x, y] = pieces.slice(0, 2).map((one) => ({ ...one, piece: { ...one.piece } }));
	x!.piece.from = [y!.piece.id];
	y!.piece.from = [x!.piece.id];
	expect(draw([x!, y!]).cards).toHaveLength(2);
});

test("the map's server gives the picture to its own page only", async () => {
	const project = fresh();
	await decide(await enter(null, project), "a.one", "First we decide this.");
	const { url, close } = await serveMap();
	try {
		const picture = await (await fetch(`${url}/api/picture?project=${encodeURIComponent(project)}`)).json();
		expect(picture).toMatchObject({ project, pieces: [{ state: "holds" }] });
		expect((await fetch(`${url}/page.ts`)).headers.get("content-type")).toContain("javascript");
		expect((await fetch(`${url}/api/picture?project=nope`)).status).toBe(404);
		expect((await fetch(`${url}/`, { method: "POST" })).status).toBe(405);
		expect((await fetch(`${url}/../ledger.ts`)).status).toBe(404);
		const { request } = await import("node:http");
		const status = await new Promise((resolve) => {
			request(`${url}/api/projects`, { headers: { host: "evil.example" } }, (answer) =>
				resolve(answer.statusCode),
			).end();
		});
		expect(status).toBe(403);
	} finally {
		await close();
	}
});
