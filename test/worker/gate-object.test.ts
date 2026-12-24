import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { hashOf } from "../../src/gate/sign";
import { askable } from "../../src/worker/gate/ask";
import type { Gate } from "../../src/worker/gate/object";
import { gateOf } from "../../src/worker/gate/stub";
import { Person } from "./client";
import { DONE, FakeConnector, newKeys, openLine, text, WRITE } from "./fake-connector";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const LOOK = { kind: "host.info" } as const;
const ANN = { id: "ann", name: "Ann" };

async function start() {
	const owner = new Person();
	const workspaceId = await owner.signUp("Owner");
	const connector = await FakeConnector.enroll(workspaceId);
	const gate = gateOf(workspaceId);
	/** Moves the Gate's clock, and lets its alarm go off. */
	const later = async (ms: number) => {
		await runInDurableObject(gate, (object: Gate) => {
			object.clock = () => Date.now() + ms;
		});
		await runDurableObjectAlarm(gate);
	};
	const state = async (id: string) => (await gate.get(id))?.state;
	return { owner, workspaceId, connector, gate, later, state };
}
type Started = Awaited<ReturnType<typeof start>>;

async function watch({ owner, workspaceId }: Started) {
	const path = `/api/workspaces/${workspaceId}/gate/operations/live`;
	const { line } = await openLine(path, { cookie: owner.cookie, origin: "https://app.test" });
	if (!line) throw new Error("No live connection");
	const next = async () => JSON.parse((await line.next()) ?? "null");
	return { line, next };
}

describe("the path of an operation", () => {
	it("runs a look and gives the agent what it found, once", async () => {
		const { connector, gate } = await start();
		await connector.connect();
		const { id, state } = await connector.ask(LOOK);
		expect(state).toBe("sent");
		const message = await connector.next("ask");
		expect(message).toMatchObject({ operationId: id, operation: LOOK, askedBy: "Claude" });
		const waited = gate.wait(id, 20_000, { askerId: "agent-1", take: true });
		await connector.answer(id, text("up 3 days"));
		expect(await waited).toMatchObject({
			state: "done",
			answer: { output: { text: "up 3 days" } },
		});
		expect(await gate.get(id)).toMatchObject({ answer: { output: { type: "nothing" } } });
	});

	it("shows a change to a person, passes the approval on, and records the result", async () => {
		const { connector, gate } = await start();
		await connector.connect();
		const phone = await newKeys();
		const change = await connector.propose();
		expect(await gate.get(change.id)).toMatchObject({
			state: "waiting",
			summary: change.plan.summary,
			plan: change.plan,
			planHash: change.planHash,
		});
		const approval = await connector.approval(change, phone);
		const approved = await gate.approve(change.id, approval, {
			publicKey: phone.publicKey,
			person: ANN,
		});
		expect(approved).toMatchObject({ ok: true, record: { state: "approved", decidedBy: "Ann" } });
		expect(await connector.next("approved")).toMatchObject({ operationId: change.id, approval });
		await connector.answer(change.id, DONE);
		expect(await gate.get(change.id)).toMatchObject({ state: "done", undoable: true });
	});

	it("undoes once, and says which operation did it", async () => {
		const { connector, gate } = await start();
		await connector.connect();
		const { id } = await connector.ask(WRITE);
		await connector.next("ask");
		await connector.answer(id, { ...DONE, plan: connector.plan(id, WRITE) } as typeof DONE);
		const operation = { kind: "undo", operationId: id } as const;
		const undo = await connector.ask(operation);
		expect(undo.undoes).toBe(id);
		await expect(connector.ask(operation)).rejects.toThrow("asked for already");
		await connector.next("ask");
		await connector.answer(undo.id, { ...DONE, undoable: false } as typeof DONE);
		expect(await gate.get(id)).toMatchObject({ undoneBy: undo.id, undoable: false });
		await expect(connector.ask(operation)).rejects.toThrow("undone already");
		await expect(connector.ask({ kind: "undo", operationId: undo.id })).rejects.toThrow("can't");
	});

	it("tells the server when a person says no, and nobody can approve after that", async () => {
		const { connector, gate } = await start();
		await connector.connect();
		const change = await connector.propose();
		expect(await gate.deny(change.id, ANN)).toMatchObject({
			ok: true,
			record: { state: "denied" },
		});
		expect(await connector.next("denied")).toMatchObject({ operationId: change.id });
		const phone = await newKeys();
		const device = { publicKey: phone.publicKey, person: ANN };
		const approval = await connector.approval(change, phone);
		expect(await gate.approve(change.id, approval, device)).toMatchObject({ ok: false });
		expect(await gate.deny(change.id, ANN)).toMatchObject({ ok: false });
	});

	it("refuses approvals that don't fit, and critical ones", async () => {
		const { connector, gate, state } = await start();
		await connector.connect();
		const [phone, other] = [await newKeys(), await newKeys()];
		const change = await connector.propose();
		const device = { publicKey: phone.publicKey, person: ANN };
		const past = Date.now() - 10 * MINUTE;
		for (const approval of [
			await connector.approval(change, other),
			await connector.approval({ ...change, planHash: "f".repeat(64) }, phone),
			await connector.approval({ ...change, id: "another" }, phone),
			await connector.approval(change, phone, { serverId: "another" }),
			await connector.approval(change, phone, { issuedAt: past, expiresAt: past + 5 * MINUTE }),
			await connector.approval(change, phone, { expiresAt: Date.now() + 60 * MINUTE }),
		]) {
			expect(await gate.approve(change.id, approval, device)).toMatchObject({ ok: false });
		}
		expect(await state(change.id)).toBe("waiting");

		const critical = await connector.propose(WRITE, {
			decision: { outcome: "approve", critical: true, reason: "Critical", ruleId: null },
		});
		const result = await gate.approve(
			critical.id,
			await connector.approval(critical, phone),
			device,
		);
		expect(result).toMatchObject({ ok: false, error: expect.stringContaining("airlock approve") });
		// The server's own command did it.
		await connector.answer(critical.id, DONE);
		expect(await gate.get(critical.id)).toMatchObject({
			state: "done",
			decidedBy: "A command on the server",
		});
	});
});

it("approves nothing that the rules have come to forbid", async () => {
	const { connector, gate, workspaceId, state } = await start();
	await connector.connect();
	const change = await connector.propose();
	const phone = await newKeys();
	const device = { publicKey: phone.publicKey, person: ANN };
	const rule = (more: object) =>
		env.DB.prepare("INSERT OR REPLACE INTO policies VALUES (?, ?, 'x', 1)")
			.bind(
				workspaceId,
				JSON.stringify({
					version: 1,
					rules: [{ id: "r", kinds: ["file.*"], critical: false, ...more }],
				}),
			)
			.run();
	const approve = async () =>
		gate.approve(change.id, await connector.approval(change, phone), device);
	await rule({ outcome: "never" });
	expect(await approve()).toMatchObject({ ok: false, error: expect.stringContaining("any more") });
	await rule({ outcome: "approve", critical: true });
	expect(await approve()).toMatchObject({ ok: false, error: expect.stringContaining("airlock") });
	expect(await state(change.id)).toBe("waiting");
	await rule({ outcome: "approve" });
	expect(await approve()).toMatchObject({ ok: true });
});

describe("answers", () => {
	it("counts one answer once, and nothing after the last word", async () => {
		const { connector, gate } = await start();
		await connector.connect();
		const { id } = await connector.ask(LOOK);
		await connector.next("ask");
		const answerId = await connector.answer(id, text("first"));
		await connector.answer(id, text("again"), answerId);
		await connector.answer(id, { state: "failed", message: "Later" });
		expect(await gate.get(id)).toMatchObject({
			state: "done",
			answer: { output: { text: "first" } },
		});
	});

	it("ignores a server that answers for another", async () => {
		const { connector, workspaceId, state } = await start();
		const other = await FakeConnector.enroll(workspaceId, "web-2");
		await connector.connect();
		await other.connect();
		const change = await connector.propose();
		await other.answer(change.id, DONE);
		expect(await state(change.id)).toBe("waiting");
	});

	it("fails an operation whose plan is for something else", async () => {
		const { connector, gate } = await start();
		await connector.connect();
		for (const change of [
			{ operation: { ...WRITE, path: "/srv/other" } as typeof WRITE },
			{ operationId: "another" },
			{ serverId: "another" },
		]) {
			const { id } = await connector.propose(WRITE, change);
			expect(await gate.get(id)).toMatchObject({ state: "failed", plan: null });
		}
		const { id } = await connector.ask(WRITE);
		const plan = connector.plan(id, WRITE);
		await connector.answer(id, { state: "waiting", plan, planHash: "f".repeat(64) });
		expect((await gate.get(id))?.state).toBe("failed");
	});

	it("records what ran even after a person said no", async () => {
		const { connector, gate, state } = await start();
		await connector.connect();
		const change = await connector.propose();
		await gate.deny(change.id, ANN);
		await connector.answer(change.id, DONE);
		expect(await state(change.id)).toBe("done");
	});

	it("refuses replayed messages, old ones, and ones with another key", async () => {
		const { connector, state } = await start();
		await connector.connect();
		const [a, b] = [await connector.ask(LOOK), await connector.ask(LOOK)];
		const answer = (operationId: string) =>
			({ type: "answer", answerId: crypto.randomUUID(), operationId, answer: text("x") }) as const;
		const good = await connector.seal(answer(a.id));
		connector.line.send(good);
		expect(await connector.next("received")).toBeTruthy();
		connector.line.send(good);
		connector.line.send(await connector.seal(answer(b.id), await newKeys()));
		connector.line.send(
			await connector.seal(answer(b.id), connector.keys, Date.now() - 6 * MINUTE),
		);
		connector.line.send("not json");
		expect(await connector.next("received", 300)).toBeNull();
		expect(await state(b.id)).toBe("sent");
	});
});

describe("connections", () => {
	it("keeps what is asked while a server is offline, and sends it when it is back", async () => {
		const { connector, gate, state } = await start();
		const { id } = await connector.ask(LOOK);
		expect(await gate.online()).toEqual([]);
		await connector.connect();
		expect(await gate.online()).toEqual([connector.server.id]);
		expect(await connector.next("ask")).toMatchObject({ operationId: id });
		// The connection drops before the answer: it comes again, as a new message.
		connector.line.close();
		await vi.waitFor(async () => expect(await gate.online()).toEqual([]));
		await connector.connect();
		expect(await connector.next("ask")).toMatchObject({ operationId: id });
		await connector.answer(id, text("x"));
		expect(await state(id)).toBe("done");
	});

	it("sends what waited with the rules as they are by then", async () => {
		const { connector, workspaceId } = await start();
		await connector.ask(LOOK);
		const policy = {
			version: 1,
			rules: [{ id: "r", outcome: "never", kinds: [], critical: false }],
		};
		await env.DB.prepare("INSERT INTO policies VALUES (?, ?, 'x', 1)")
			.bind(workspaceId, JSON.stringify(policy))
			.run();
		await connector.connect();
		expect(await connector.next("ask")).toMatchObject({ policy });
	});

	it("doesn't send what waited longer than ten minutes", async () => {
		const { connector, later, state } = await start();
		const { id } = await connector.ask(LOOK);
		await later(11 * MINUTE);
		expect(await state(id)).toBe("expired");
	});

	it("goes on after sleeping, with the same connections", async () => {
		const started = await start();
		const { connector, gate, state } = started;
		await connector.connect();
		const { line, next } = await watch(started);
		await next();
		const change = await connector.propose();
		await evictDurableObject(gate);
		const phone = await newKeys();
		const device = { publicKey: phone.publicKey, person: ANN };
		const approval = await connector.approval(change, phone);
		expect(await gate.approve(change.id, approval, device)).toMatchObject({ ok: true });
		expect(await connector.next("approved")).toMatchObject({ operationId: change.id });
		await evictDurableObject(gate);
		await connector.answer(change.id, DONE);
		expect(await state(change.id)).toBe("done");
		expect(await gate.online()).toEqual([connector.server.id]);
		expect(line.closed).toBeNull();
		const states = [];
		for (let i = 0; i < 4; i++) states.push((await next()).operation.state);
		expect(states).toEqual(["sent", "waiting", "approved", "done"]);
	});

	it("replaces a server's first connection with its second", async () => {
		const { connector, gate } = await start();
		await connector.connect();
		const first = connector.line;
		await connector.connect();
		expect((await first.end())?.code).toBe(4001);
		expect(await gate.online()).toEqual([connector.server.id]);
		const { id } = await connector.ask(LOOK);
		expect(await connector.next("ask")).toMatchObject({ operationId: id });
	});

	it("lets nobody in without the server's key, and doesn't disturb the real one", async () => {
		const { connector, gate, workspaceId } = await start();
		await connector.connect();
		const impostor = await FakeConnector.enroll(workspaceId);
		Object.assign(impostor, { server: connector.server });
		expect(await impostor.connect()).toBeNull();
		expect((await impostor.line.end())?.code).toBe(4003);
		const path = `/api/connector/connect?server=${connector.server.id}`;
		const knocks = [];
		for (let i = 0; i < 25; i++) knocks.push((await openLine(path)).line);
		expect((await knocks[0]?.end())?.code).toBe(4003);
		expect(knocks.at(-1)?.closed).toBeNull();
		expect(connector.line.closed).toBeNull();
		expect(await gate.online()).toEqual([connector.server.id]);
		expect((await openLine("/api/connector/connect?server=nothing")).status).toBe(404);
		// Nor do they keep the real one out when it comes back.
		expect(await connector.connect()).not.toBeNull();
	});

	it("tells a server that its clock is wrong, instead of refusing all it says", async () => {
		const { connector, gate } = await start();
		for (const [off, how] of [
			[MINUTE, "60 s ahead"],
			[-10 * MINUTE, "600 s behind"],
		] as const) {
			connector.clockOff = off;
			expect(await connector.connect()).toBeNull();
			const end = await connector.line.end();
			expect(end).toEqual({ code: 4004, reason: expect.stringContaining(how) });
		}
		expect(await gate.online()).toEqual([]);
		connector.clockOff = 20_000;
		expect(await connector.connect()).not.toBeNull();
	});

	it("continues above the highest number the server has seen", async () => {
		const { connector } = await start();
		connector.seen = 500;
		await connector.connect();
		await connector.ask(LOOK);
		expect((await connector.next("ask"))?.seq).toBeGreaterThan(500);
	});

	it("sends several things in order", async () => {
		const { connector } = await start();
		await connector.connect();
		const ids = (await Promise.all(Array.from({ length: 12 }, () => connector.ask(LOOK)))).map(
			({ id }) => id,
		);
		// The fake throws when one comes with an old number.
		const got: (string | undefined)[] = [];
		for (const _ of ids) got.push((await connector.next("ask"))?.operationId);
		expect(got.sort()).toEqual(ids.sort());
	});

	it("saves what a server says about itself", async () => {
		const { connector } = await start();
		await connector.connect();
		const about = {
			hostname: "web-1",
			version: "0.1.0",
			policyHash: "0".repeat(64),
			policy: { version: 1 as const, rules: [] },
			databases: ["shop"],
			devices: [],
			paused: false,
		};
		connector.line.send(await connector.seal({ type: "about", about }));
		await vi.waitFor(async () => {
			const row = await env.DB.prepare("SELECT about, last_seen_at FROM servers WHERE id = ?")
				.bind(connector.server.id)
				.first<{ about: string; last_seen_at: number }>();
			expect(JSON.parse(row?.about ?? "null")).toEqual(about);
			expect(row?.last_seen_at).toBeGreaterThan(0);
		});
	});
});

describe("screens", () => {
	it("hear when a server says something new about itself", async () => {
		const started = await start();
		const { connector } = started;
		await connector.connect();
		const { next } = await watch(started);
		expect(await next()).toEqual({ online: [connector.server.id] });
		const about = {
			hostname: "web-1",
			version: "1",
			policyHash: "a".repeat(64),
			policy: { version: 1 as const, rules: [] },
			databases: ["shop"],
			devices: [],
			paused: true,
		};
		connector.line.send(await connector.seal({ type: "about", about }));
		expect(await next()).toEqual({ online: [connector.server.id] });
		// Whoever asks again at that moment gets the new one.
		const sql = "SELECT about FROM servers WHERE id = ?";
		const saved = await env.DB.prepare(sql).bind(connector.server.id).first<string>("about");
		expect(JSON.parse(saved ?? "null")).toEqual(about);
	});

	it("show changes and who is online as they happen, without contents", async () => {
		const started = await start();
		const { connector } = started;
		const { next, line } = await watch(started);
		expect(await next()).toEqual({ online: [] });
		await connector.connect();
		expect(await next()).toEqual({ online: [connector.server.id] });
		const { id } = await connector.propose();
		expect(await next()).toMatchObject({ operation: { id, state: "sent" } });
		const waiting = await next();
		expect(waiting).toMatchObject({ operation: { id, state: "waiting", plan: null } });
		expect(JSON.stringify(waiting)).not.toContain("NEW-LINE");
		line.send("ping");
		expect(await line.next()).toBe("pong");
	});

	it("hear that a server went silent after someone approved", async () => {
		const started = await start();
		const { connector, gate, later, state } = started;
		await connector.connect();
		const change = await connector.propose();
		const { next } = await watch(started);
		expect(await next()).toEqual({ online: [connector.server.id] });
		const phone = await newKeys();
		const device = { publicKey: phone.publicKey, person: ANN };
		await gate.approve(change.id, await connector.approval(change, phone), device);
		expect(await next()).toMatchObject({ operation: { state: "approved" } });
		const alarm = await runInDurableObject(gate, (_, { storage }) => storage.getAlarm());
		expect(alarm).toBeLessThan(Date.now() + 2 * MINUTE);
		await later(96_000);
		expect(await next()).toEqual({ online: [] });
		expect(await state(change.id)).toBe("approved");
	});

	it("close when the person is removed, and refuse other sites and strangers", async () => {
		const started = await start();
		const { owner, workspaceId, gate } = started;
		const { line } = await watch(started);
		const { data } = await owner.call<{ user: { id: string } }>("GET", "/auth/me");
		await gate.dropPerson(data.user.id);
		expect((await line.end())?.code).toBe(4000);

		const path = `/api/workspaces/${workspaceId}/gate/operations/live`;
		const from = (origin: string, cookie: string) => openLine(path, { origin, cookie });
		expect((await from("https://evil.test", owner.cookie)).status).toBe(403);
		const stranger = new Person();
		await stranger.signUp("Stranger");
		expect((await from("https://app.test", stranger.cookie)).status).toBe(404);
		expect((await from("https://app.test", "")).status).toBe(401);
	});
});

it("closes the screens of someone who signs out", async () => {
	const started = await start();
	const { line } = await watch(started);
	await started.owner.call("POST", "/auth/logout");
	expect((await line.end())?.code).toBe(4000);
});

describe("the list", () => {
	it("filters, pages, and keeps plans for the single one", async () => {
		const { connector, gate, owner, workspaceId } = await start();
		await connector.connect();
		const change = await connector.propose();
		const ids = [change.id];
		for (let i = 0; i < 54; i++) {
			ids.push((await connector.ask(LOOK, { id: `agent-${i % 3}`, name: "Claude" })).id);
		}
		const get = (query: string) =>
			owner.call<{ operations: { id: string; plan: unknown }[]; more: boolean }>(
				"GET",
				`/workspaces/${workspaceId}/gate/operations${query}`,
			);
		const first = (await get("")).data;
		const second = (await get(`?before=${first.operations.at(-1)?.id}`)).data;
		expect([first.more, second.more]).toEqual([true, false]);
		const all = [...first.operations, ...second.operations].map(({ id }) => id);
		expect(all).toEqual(ids.reverse());
		const waiting = (await get("?state=waiting,approved")).data.operations;
		expect(waiting).toMatchObject([{ id: change.id, plan: null }]);
		const later = { since: Date.now() + MINUTE };
		expect(await gate.list(later)).toEqual([]);
		expect(await gate.list({ since: 0, until: later.since, limit: 1000 })).toHaveLength(55);
		expect((await get("?agent=nobody")).data.operations).toEqual([]);
		expect((await get("?serverId=nothing")).data.operations).toEqual([]);
		expect((await get("?state=nonsense")).status).toBe(400);
		expect((await get("?changes=1")).data).toMatchObject({
			operations: [{ id: change.id }],
			more: false,
		});
		const path = `/workspaces/${workspaceId}/gate/operations/${change.id}`;
		expect((await owner.call("GET", path)).data).toMatchObject({
			operation: { plan: change.plan },
		});
	});

	it("finds what waits without reading the whole history", async () => {
		const { connector, gate, workspaceId } = await start();
		await connector.connect();
		const change = await connector.propose();
		const known = await askable(env.DB, workspaceId, connector.server.id);
		if (!known) throw new Error("No server");
		await runInDurableObject(gate, (_, { storage }) => {
			storage.sql.exec(
				`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
				 INSERT INTO operations (id, server_id, server_name, asked_by, asker_id, operation, state,
					summary, cleared, created_at, updated_at)
				 SELECT 'old-' || i, 's', 's', 'a', 'a', '{"kind":"host.info"}', 'done', 'x', 1, ? + i, 1 FROM n`,
				Date.now() - 2 * DAY,
			);
		});
		const read = await runInDurableObject(gate, async (object: Gate, { storage }) => {
			const run = storage.sql.exec.bind(storage.sql);
			const cursors: { rowsRead: number }[] = [];
			storage.sql.exec = ((...input: Parameters<typeof run>) => {
				const cursor = run(...input);
				cursors.push(cursor);
				return cursor;
			}) as typeof run;
			const rows = async (work: () => Promise<unknown>) => {
				cursors.length = 0;
				await work();
				return cursors.reduce((sum, { rowsRead }) => sum + rowsRead, 0);
			};
			const found = await object.list({ states: ["sent", "waiting"] });
			return {
				ids: found.map(({ id }) => id),
				waiting: await rows(() => object.list({ states: ["sent", "waiting"] })),
				page: await rows(() => object.list({})),
				ask: await rows(() => object.ask({ ...known, operation: LOOK, asker: ANN })),
				deny: await rows(() => object.deny(change.id, ANN)),
				alarm: await rows(() => object.alarm()),
			};
		});
		expect(read.ids).toEqual([change.id]);
		expect(read.page).toBeLessThan(120);
		for (const rows of [read.waiting, read.ask, read.deny, read.alarm]) {
			expect(rows).toBeLessThan(40);
		}
	});

	it("gives an agent only its own", async () => {
		const { connector, gate } = await start();
		const { id } = await connector.ask(LOOK);
		expect(await gate.get(id, { askerId: "agent-2" })).toBeNull();
		expect(await gate.wait(id, 10, { askerId: "agent-2" })).toBeNull();
		expect(await gate.wait(id, 10, { askerId: "agent-1" })).toMatchObject({ state: "sent" });
	});

	it("has room for 25 open operations each and 100 in all, and always for an undo", async () => {
		const { connector } = await start();
		await connector.connect();
		const done = await connector.ask(WRITE);
		await connector.next("ask");
		await connector.answer(done.id, DONE);
		connector.line.close();
		const agent = (n: number) => ({ id: `agent-${n}`, name: "Claude" });
		for (let n = 0; n < 4; n++) {
			for (let i = 0; i < 25; i++) await connector.ask(LOOK, agent(n));
			if (n < 3) {
				await expect(connector.ask(LOOK, agent(n))).rejects.toThrow("25 operations of yours");
			}
		}
		await expect(connector.ask(LOOK, agent(5))).rejects.toThrow("100 operations are open");
		expect((await connector.ask({ kind: "undo", operationId: done.id }, ANN)).state).toBe("sent");
	});

	it("denies what a revoked token still waits for", async () => {
		const { connector, gate, state } = await start();
		await connector.connect();
		const change = await connector.propose();
		const other = await connector.ask(LOOK, { id: "agent-2", name: "Codex" });
		await gate.dropAsker("agent-1");
		expect([await state(change.id), await state(other.id)]).toEqual(["denied", "sent"]);
	});
});

describe("what is kept", () => {
	/** Everything the Gate stores, as text. */
	const stored = (gate: Started["gate"]) =>
		runInDurableObject(gate, (_, { storage }) =>
			JSON.stringify(storage.sql.exec("SELECT * FROM operations").toArray()),
		);

	it("deletes what a look found after ten minutes", async () => {
		const { connector, gate, later, state } = await start();
		await connector.connect();
		const { id } = await connector.ask(LOOK);
		await connector.next("ask");
		await connector.answer(id, text("FOUND"));
		expect(await stored(gate)).toContain("FOUND");
		await later(11 * MINUTE);
		expect(await stored(gate)).not.toContain("FOUND");
		expect(await state(id)).toBe("done");
	});

	it("ends what waited for a day, and deletes contents and previews", async () => {
		const { connector, gate, later } = await start();
		await connector.connect();
		const waiting = await connector.propose();
		const { id } = await connector.ask(WRITE);
		await connector.next("ask");
		await connector.answer(id, { ...DONE, plan: connector.plan(id, WRITE) } as typeof DONE);
		expect(await stored(gate)).toContain("OLD-LINE");
		await later(DAY + MINUTE);
		expect(await stored(gate)).not.toMatch(/OLD-LINE|NEW-LINE/);
		expect(await gate.get(waiting.id)).toMatchObject({ state: "expired", plan: null });
		expect(await gate.get(id)).toMatchObject({
			state: "done",
			summary: "Write /srv/app/.env.example",
			operation: { path: "/srv/app/.env.example", content: "" },
		});
	});

	it("deletes both texts of a change to a part of a file", async () => {
		const { connector, gate, later } = await start();
		await connector.connect();
		const edit = {
			kind: "file.edit",
			path: "/srv/a",
			find: "OLD-LINE",
			replace: "NEW-LINE",
		} as const;
		const { id } = await connector.ask(edit);
		await connector.next("ask");
		await connector.answer(id, { ...DONE, plan: connector.plan(id, edit) } as typeof DONE);
		expect(await stored(gate)).toContain("OLD-LINE");
		await later(DAY + MINUTE);
		expect(await stored(gate)).not.toMatch(/OLD-LINE|NEW-LINE/);
		expect((await gate.get(id))?.operation).toMatchObject({ path: "/srv/a" });
	});

	it("says so when a server never told how an approved change ended", async () => {
		const { connector, gate, later } = await start();
		await connector.connect();
		const phone = await newKeys();
		const change = await connector.propose();
		const device = { publicKey: phone.publicKey, person: ANN };
		await gate.approve(change.id, await connector.approval(change, phone), device);
		await later(61 * MINUTE);
		expect(await gate.get(change.id)).toMatchObject({
			state: "failed",
			answer: { message: expect.stringContaining("look before trying again") },
		});
	});

	it("shows history for as long as the plan says, and keeps it for a year", async () => {
		const { connector, gate, later, owner, workspaceId } = await start();
		await later(-8 * DAY);
		const { id } = await connector.ask(LOOK);
		const path = `/workspaces/${workspaceId}/gate/operations`;
		const shown = async () => [
			(await owner.call<{ operations: unknown[] }>("GET", path)).data.operations.length,
			(await owner.call("GET", `${path}/${id}`)).status,
		];
		expect(await shown()).toEqual([0, 404]);
		await env.DB.prepare(
			"INSERT INTO subscriptions (id, workspace_id, status, plan, interval, asked_at) VALUES (?, ?, 'active', 'solo', 'month', 1)",
		)
			.bind(crypto.randomUUID(), workspaceId)
			.run();
		expect(await shown()).toEqual([1, 200]);
		await later(350 * DAY);
		expect(await gate.get(id)).not.toBeNull();
		await later(359 * DAY);
		expect(await gate.get(id)).toBeNull();
	});

	it("has the same key every time, and never gives out the private half", async () => {
		const { gate } = await start();
		const keys = await Promise.all([gate.publicKey(), gate.publicKey()]);
		expect(new Set([...keys, await gate.publicKey()]).size).toBe(1);
	});

	it("forgets a removed server, a deleted person and a deleted workspace", async () => {
		const { connector, gate, owner, workspaceId } = await start();
		await connector.connect();
		const change = await connector.propose();
		await gate.deny(change.id, ANN);
		await gate.forgetPerson(ANN.id);
		expect(await stored(gate)).not.toContain("Ann");
		await gate.dropServer(connector.server.id);
		expect((await connector.line.end())?.code).toBe(4002);
		expect(await gate.list({})).toEqual([]);

		const other = await FakeConnector.enroll(workspaceId);
		await other.connect();
		await other.ask(LOOK);
		const name = (await env.DB.prepare("SELECT name FROM workspaces WHERE id = ?")
			.bind(workspaceId)
			.first<string>("name")) as string;
		const removed = await owner.call("DELETE", `/workspaces/${workspaceId}`, { name });
		expect(removed.status).toBe(200);
		expect((await other.line.end())?.code).toBe(4002);
		const left = await runInDurableObject(gate, async (_, { storage }) => ({
			tables: storage.sql
				.exec("SELECT name FROM sqlite_master WHERE name = 'operations'")
				.toArray(),
			values: [...(await storage.list())],
			alarm: await storage.getAlarm(),
		}));
		expect(left).toEqual({ tables: [], values: [], alarm: null });
	});

	it("erases the workspaces that go with an account, and the name in the others", async () => {
		const { owner, workspaceId, connector, gate } = await start();
		const guest = new Person();
		const own = await guest.signUp("Guest");
		const { data } = await guest.call<{ user: { id: string } }>("GET", "/auth/me");
		const invite = await owner.call<{ token: string }>(
			"POST",
			`/workspaces/${workspaceId}/invites`,
			{ role: "member" },
		);
		await guest.call("POST", `/join/${invite.data.token}`);
		const { id } = await connector.ask(LOOK);
		await gate.deny(id, { id: data.user.id, name: "Guest" });
		const alone = await FakeConnector.enroll(own);
		await alone.ask(LOOK);
		const gone = await guest.call("DELETE", "/account", { password: "correct horse battery" });
		expect(gone.status).toBe(200);
		expect(await stored(gate)).not.toContain("Guest");
		const tables = await runInDurableObject(gateOf(own), (_, { storage }) =>
			storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'operations'").toArray(),
		);
		expect(tables).toEqual([]);
	});
});

it("writes few rows for one full change", async () => {
	const { connector, gate } = await start();
	await connector.connect();
	await runInDurableObject(gate, (_, { storage }) => {
		const { sql } = storage;
		const run = sql.exec.bind(sql);
		const cursors: { rowsWritten: number }[] = [];
		Object.assign(globalThis, { cursors });
		sql.exec = ((...input: Parameters<typeof run>) => {
			const cursor = run(...input);
			cursors.push(cursor);
			return cursor;
		}) as typeof sql.exec;
	});
	const phone = await newKeys();
	const change = await connector.propose();
	const approval = await connector.approval(change, phone);
	await gate.approve(change.id, approval, { publicKey: phone.publicKey, person: ANN });
	await connector.next("approved");
	await connector.answer(change.id, DONE);
	const { cursors } = globalThis as unknown as { cursors: { rowsWritten: number }[] };
	const written = cursors.reduce((sum, { rowsWritten }) => sum + rowsWritten, 0);
	console.log(`Rows written for one change: ${written}`);
	expect(written).toBeGreaterThan(5);
	expect(written).toBeLessThan(25);
	expect(await hashOf(change.plan)).toBe(change.planHash);
});
