import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import type { Falls, Line, Piece, PieceDetail, Proof, Stands } from "../../src/shared/memory.ts";
import { diff } from "../../src/web/pages/memory/diff.ts";
import { foldersOf, LINE, layout, TO_WORDS } from "../../src/web/pages/memory/layout.ts";
import { testApp } from "./helpers.ts";

/** A project with one commit, in a hub of its own. */
async function project() {
	const path = realpathSync(mkdtempSync(join(tmpdir(), "memory-")));
	const { hub, call } = await testApp();
	onTestFinished(() => rmSync(path, { recursive: true, force: true }));
	const git = (...args: string[]) =>
		execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
			cwd: path,
			encoding: "utf8",
		}).trim();
	const commit = (subject: string, text: string) => {
		writeFileSync(join(path, "app.ts"), text);
		git("add", "-A");
		git("commit", "-qm", subject);
		return git("rev-parse", "HEAD");
	};
	git("init", "-q", "-b", "main");
	const first = commit("Start", "export const port = 1;\n");
	hub.db.run("INSERT INTO projects (id, name, path, created_at) VALUES ('p', 'P', ?, '2026-01-01')", path);
	const ask = async <T>(route: string, json?: unknown, method?: string) => {
		const answer = await call(`/api/memory/p${route}`, { json, method });
		return { status: answer.status, body: (await answer.json()) as T };
	};
	const add = async (claim: string, more: object = {}) => {
		const { status, body } = await ask<{ id: string }>("/pieces", { kind: "fact", claim, ...more });
		expect(status).toBe(200);
		return body.id;
	};
	const stands = async (at?: string) => (await ask<Stands>(`/stands${at ? `?at=${at}` : ""}`)).body;
	return { hub, path, git, commit, first, ask, add, stands, call };
}

test("a project without a memory has none, and gets one with its first piece", async () => {
	const { ask, add, git } = await project();
	expect((await ask("/pieces")).body).toEqual([]);
	expect(git("for-each-ref", "refs/crosstie")).toBe("");
	const id = await add("The port is 1.", { ties: ["app.ts#port"] });
	const { body } = await ask<Piece[]>("/pieces");
	expect(body).toMatchObject([{ id, by: { agent: "You", trust: "person" }, ties: [{ symbol: "port" }] }]);
	expect(git("status", "--porcelain")).toBe("");
});

test("a piece at one commit and another, with the code then and now", async () => {
	const { ask, add, stands, commit, first } = await project();
	const id = await add("The port is 1.", { ties: ["app.ts#port"] });
	commit("Port", "export const port = 2;\n");
	expect((await stands())[id]).toMatchObject({ state: "check" });
	expect((await stands(first))[id]).toMatchObject({ state: "holds" });
	const { body } = await ask<PieceDetail>(`/pieces/${id}`);
	expect(body.code).toMatchObject([
		{ path: "app.ts", was: "export const port = 1;", now: "export const port = 2;" },
	]);
	const { body: line } = await ask<Line>("/line");
	expect(line).toMatchObject({ current: "main", branch: "main", more: false });
	expect(line.commits.map((one) => one.subject)).toEqual(["Start", "Port"]);

	expect((await ask(`/pieces/${id}/confirm`, undefined, "POST")).status).toBe(200);
	expect((await stands())[id]).toMatchObject({ state: "holds" });
	await ask(`/pieces/${id}/refute`, { reason: "It is 2" });
	expect((await stands())[id]).toMatchObject({
		state: "refuted",
		because: expect.stringContaining("It is 2"),
	});
	expect((await ask<PieceDetail>(`/pieces/${id}`)).body.history.map((event) => event.t)).toEqual([
		"confirm",
		"refute",
	]);
});

test("taking back shows first what falls, and changes nothing until it is done", async () => {
	const { ask, add, stands, hub, path } = await project();
	const { open } = await import("crosstie");
	const crosstie = await open(path);
	const by = { agent: "Agent 1", run: "r1", trust: "agent" as const };
	const [below, beside] = [
		await crosstie.remember({ kind: "fact", claim: "The server uses port 1.", by }),
		await crosstie.remember({ kind: "fact", claim: "Tests need no network at all.", by }),
	].map((kept) => kept.piece.id);
	const above = await crosstie.remember({
		kind: "rule",
		claim: "The proxy must forward to the server.",
		from: [below!],
		by: { agent: "Agent 2", trust: "agent" },
	});
	crosstie.close();
	const mine = await add("Bookings are written in the evening.");
	const told: string[] = [];
	hub.bus.listen(({ topic }) => told.push(topic));

	const { body } = await ask<Falls>("/falls?run=r1");
	expect(new Set(body.taken)).toEqual(new Set([below, beside]));
	expect(body.falls).toEqual([above.piece.id]);
	expect((await stands())[below!]).toMatchObject({ state: "holds" });

	expect((await ask("/withdraw", { run: "r1", reason: "" })).status).toBe(400);
	expect((await ask("/withdraw", { run: "r1", reason: "It read the wrong branch" })).status).toBe(200);
	const after = await stands();
	expect([below!, beside!, above.piece.id, mine].map((id) => after[id]!.state)).toEqual([
		"withdrawn",
		"withdrawn",
		"shaken",
		"holds",
	]);
	await expect.poll(() => told, { timeout: 10_000 }).toContain("memory");
});

test("a proof confirms or refutes", async () => {
	const { ask, add, stands } = await project();
	const good = await add("The file is there.", { proof: "test -f app.ts" });
	const bad = await add("There is a second file called other.", { proof: "echo looked; test -f other.ts" });
	expect((await ask<Proof>(`/pieces/${good}/prove`, undefined, "POST")).body.result).toBe("confirmed");
	const { body } = await ask<Proof>(`/pieces/${bad}/prove`, undefined, "POST");
	expect(body).toMatchObject({ result: "refuted", output: expect.stringContaining("looked") });
	expect((await stands())[bad]).toMatchObject({ state: "refuted" });
});

test("what is refused, in words for a person", async () => {
	const { ask, call, hub } = await project();
	const wrong = async (route: string, json?: unknown) => {
		const { status, body } = await ask<{ error: string }>(route, json);
		return [status, body.error];
	};
	expect(await wrong("/pieces", { kind: "fact", claim: " " })).toEqual([
		400,
		"Say what is true, in one sentence.",
	]);
	const [status, words] = await wrong("/pieces", { kind: "fact", claim: "A thing holds.", ties: ["no.ts"] });
	expect(status).toBe(400);
	expect(words).toMatch(/There is no no\.ts/);
	expect(await wrong("/stands?at=--all")).toEqual([400, "That isn't a commit."]);
	expect(await wrong("/line?branch=--output=x")).toEqual([404, "That branch is gone."]);
	expect((await wrong("/pieces/zzzz"))[0]).toBe(404);
	expect((await call("/api/memory/nope/pieces")).status).toBe(404);
	hub.db.run(
		"INSERT INTO projects (id, name, path, created_at) VALUES ('gone', 'G', '/no/such/folder', 'x')",
	);
	const gone = await call("/api/memory/gone/pieces");
	expect(gone.status).toBe(400);
	expect(((await gone.json()) as { error: string }).error).not.toBe("");
});

const piece = (id: string, path?: string, from: string[] = []): Piece => ({
	t: "piece",
	id,
	on: `2026-01-01T00:00:${id.padStart(2, "0")}`,
	kind: "fact",
	claim: id,
	ties: path ? [{ path, hash: "" }] : [],
	from,
	at: "",
	by: { agent: "a", trust: "agent" },
});

test("the picture: no words on top of others, nothing outside, what rests on something follows it", () => {
	const many = Array.from({ length: 500 }, (_, i) =>
		piece(
			String(i),
			i % 7 ? `src/d${i % 30}/f${i % 83}.ts` : undefined,
			i % 5 || i < 9 ? [] : [String(i - 8)],
		),
	);
	for (const width of [358, 740, 1150, 1900]) {
		for (const read of [true, false]) {
			const plan = layout(many, width, read);
			expect(plan.dense).toBe(!read);
			const boxes = [...plan.spots.values()].map(({ x, y, words, lines }) => ({
				left: x - 10,
				right: read ? x + TO_WORDS + words : x + 10,
				top: y - 10,
				bottom: y - 10 + lines * LINE,
			}));
			expect(boxes.length).toBe(500);
			boxes.sort((a, b) => a.top - b.top);
			boxes.forEach((a, i) => {
				expect(a.left).toBeGreaterThanOrEqual(0);
				expect(a.right).toBeLessThanOrEqual(width + 0.5);
				expect(a.top).toBeGreaterThanOrEqual(0);
				expect(a.bottom).toBeLessThanOrEqual(plan.height + 0.5);
				for (const b of boxes.slice(i + 1)) {
					if (b.top >= a.bottom) break;
					expect(a.right <= b.left || b.right <= a.left).toBe(true);
				}
			});
			expect(plan.ties.length).toBe(many.reduce((sum, { from }) => sum + from.length, 0));
		}
	}
	const chain = [piece("1", "a.ts"), piece("2", undefined, ["1"]), piece("3", undefined, ["2"])];
	const wide = layout(chain, 900).spots;
	expect(wide.get("2")!.x).toBeGreaterThan(wide.get("1")!.x);
	expect(wide.get("3")).toMatchObject({ y: wide.get("1")!.y });
	// A reason is always left of what rests on it, in whatever files they are.
	const across = [piece("1", "z.ts"), piece("2", "a.ts", ["1"]), piece("3", "m.ts", ["2", "1"])];
	const drawn = layout(across, 1100);
	for (const { from, to } of drawn.ties)
		expect(drawn.spots.get(from)!.x).toBeLessThan(drawn.spots.get(to)!.x);
	expect(drawn.roots.map(({ file, to }) => `${file} ${to}`).sort()).toEqual(["a.ts 2", "m.ts 3", "z.ts 1"]);
	const narrow = layout(chain, 358).spots;
	expect(narrow.get("3")!.y).toBeGreaterThan(narrow.get("2")!.y);
	// Circles and very long chains, which someone else's log could hold.
	expect(layout([piece("1", "a", ["2"]), piece("2", "a", ["1"])], 900).spots.size).toBe(2);
	expect(layout([piece("1", undefined, ["2"]), piece("2", undefined, ["1"])], 900).spots.size).toBe(2);
	const long = Array.from({ length: 3000 }, (_, i) => piece(String(i), "a", i ? [String(i - 1)] : []));
	expect(layout(long, 900, true).spots.size).toBe(3000);
	expect(layout(long.reverse(), 900, true).spots.size).toBe(3000);
	expect(layout([], 900).height).toBe(0);
});

test("a deep tree of folders is joined until it can be read", () => {
	const paths = Array.from({ length: 200 }, (_, i) => `packages/p${i % 5}/src/d${i}/file.ts`);
	expect(new Set(foldersOf(paths).values()).size).toBe(5);
	expect(foldersOf(["README.md", "src/a.ts"]).get("README.md")).toBe("");
});

test("a diff keeps what is the same", () => {
	const signs = (then: string, now: string) =>
		diff(then, now)
			.map(({ sign, text }) => sign + text)
			.join("|");
	expect(signs("a\nb\nc", "a\nx\nc")).toBe(" a|-b|+x| c");
	expect(signs("a", "a\nb")).toBe(" a|+b");
});

test("the list of projects says whose folder is gone, and which have a memory", async () => {
	const { hub, call, add } = await project();
	hub.db.run(
		"INSERT INTO projects (id, name, path, created_at) VALUES ('g', 'Gone', '/nowhere/gone', '2026-01-01')",
	);
	const listed = await (await call("/api/memory")).json();
	expect(listed).toMatchObject([
		{ id: "g", here: false, known: false },
		{ id: "p", here: true, known: false },
	]);
	await add("The port is 1.");
	expect(await (await call("/api/memory")).json()).toMatchObject([{ known: false }, { known: true }]);
});
