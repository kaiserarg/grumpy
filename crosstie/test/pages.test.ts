// Pages for people: what they are made of, and what happens to them when the facts change.

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test } from "vitest";
import { blocksOf } from "../src/blocks.ts";
import { home, open, projects } from "../src/index.ts";
import { Ledger } from "../src/ledger.ts";
import { serveMap } from "../src/map/server.ts";
import { pageText } from "../src/tools.ts";
import type { By, Crosstie } from "../src/types.ts";

const by: By = { agent: "planner", role: "product", trust: "agent" };
const opened: Crosstie[] = [];
afterEach(() => {
	for (const memory of opened.splice(0)) memory.close();
});
let count = 0;
async function start() {
	const memory = await open(null, { project: `Pages ${++count}` });
	opened.push(memory);
	const decide = async (subject: string, answer: string, replaces: string[] = []) => {
		const done = await memory.decide({ subject, answer, by, replaces });
		if (done.status !== "decided") throw new Error(done.status);
		return done.piece.id;
	};
	return { memory, decide };
}

test("text on a page can't become anything but text, and a statement without a fact says so", () => {
	const blocks = blocksOf(
		"# T\n\n<img src=x> [link](javascript:alert(1)) [abcdefgh].\n\nTwo things:\n- one [abcdefgh, bcdefghi]\n- two\n\n## Not in the memory\nThe price.",
	);
	expect(blocks.map(({ type, backed }) => [type, backed])).toEqual([
		["title", true],
		["text", true],
		["text", true],
		["item", true],
		["item", false],
		["heading", true],
		["text", true],
	]);
	expect(blocks[1]!.bits).toEqual([
		{ type: "text", text: "<img src=x> [link](javascript:alert(1)) " },
		{ type: "cite", to: ["abcdefgh"] },
		{ type: "text", text: "." },
	]);
});

test("a page follows a fact through all that took its place, and is written again under its own name", async () => {
	const { memory, decide } = await start();
	const first = await decide("a.price", "The price is $1.");
	const page = await memory.savePage({
		title: "Preis: ü & co",
		body: `It is $1 [${first.slice(0, 8)}].`,
		by,
	});
	expect(page.page).toMatch(/^preis-u-co-[0-9a-f]{4}$/);
	const second = await decide("a.price", "The price is $2.", [first]);
	const third = await decide("a.price", "The price is $3.", [second]);
	const now = (await memory.page(page.page))!;
	expect(now.facts).toMatchObject([{ id: first, now: "replaced", newer: { id: third } }]);
	expect(pageText(now)).toContain(`Now: ${third.slice(0, 8)}`);
	const again = { title: "Price", body: `It is $3 [${third.slice(0, 8)}].`, page: page.page, by };
	expect(await memory.savePage(again)).toMatchObject({ page: page.page, versions: 2, changed: 0 });
	expect(await memory.pages()).toHaveLength(1);
	await expect(memory.savePage({ ...again, page: "other-0000" })).rejects.toThrow("There is no page");
	expect(await memory.dropPage(page.page, by)).toBe(true);
	expect(await memory.pages()).toEqual([]);
	expect(await memory.dropPage(page.page, by)).toBe(false);
});

test("a page goes along to another machine", async () => {
	const { memory, decide } = await start();
	const id = await decide("a.b", "The colour is green.");
	await memory.savePage({ title: "Colours", body: `Green [${id.slice(0, 8)}].`, by });
	const from = await Ledger.open(null, memory.project);
	const to = await Ledger.open(null, `${memory.project} copy`);
	expect(to.import(await from.lines()).damaged).toEqual([]);
	from.close();
	to.close();
	const copy = await open(null, { project: `${memory.project} copy` });
	opened.push(copy);
	expect(await copy.pages()).toMatchObject([{ title: "Colours", changed: 0 }]);
});

test("the map's server gives the pages, and everything the page needs to show them", async () => {
	const { memory, decide } = await start();
	const id = await decide("a.b", "The colour is green.");
	const { page } = await memory.savePage({ title: "Colours", body: `Green [${id.slice(0, 8)}].`, by });
	const { url, close } = await serveMap();
	try {
		const query = new URLSearchParams({ project: memory.project, page });
		expect(await (await fetch(`${url}/api/pages?${query}`)).json()).toHaveLength(1);
		expect(await (await fetch(`${url}/api/page?${query}`)).json()).toMatchObject({ facts: [{ id }] });
		// Browsers follow these from one to the next.
		for (const path of ["/page.ts", "/pages.ts", "/layout.ts", "/blocks.ts"]) {
			const code = await (await fetch(url + path)).text();
			for (const [, to] of code.matchAll(/^import [^;]*? from "([^"]+)";/gm)) {
				const next = await fetch(new URL(to!, url + path));
				expect([path, to, next.status]).toEqual([path, to, 200]);
			}
		}
	} finally {
		await close();
	}
});

test("a database from before projects could be shared is taken along", async () => {
	const { memory, decide } = await start();
	await decide("a.b", "The colour is green.");
	const db = new DatabaseSync(join(home(), "crosstie.db"));
	db.exec("DROP TABLE shared; DROP TABLE unsent; PRAGMA user_version = 1;");
	db.close();
	expect(projects().find(({ name }) => name === memory.project)).toMatchObject({ pieces: 1, shared: null });
	await decide("a.c", "The shape is round.");
});
