import { readdir, readFile } from "node:fs/promises";
import { describe, expect, test, vi } from "vitest";
import type { Answer } from "../../src/gate/messages.ts";
import type { Operation } from "../../src/gate/operations.ts";
import { type Draft, Refusal } from "../src/executor.ts";
import type { Runner } from "../src/registry.ts";
import { approvalOf, newKeys, rules, testDispatch } from "./service.ts";

const write: Operation = { kind: "file.write", path: "/srv/a", content: "new" };
const read: Operation = { kind: "file.read", path: "/srv/a", offset: 0, length: 100 };
const reason = (answer: Answer | undefined) =>
	answer?.state === "refused" ? answer.decision.reason : `not refused: ${JSON.stringify(answer)}`;

describe("asking", () => {
	test("a look runs at once, and what it found is never on disk", async () => {
		const t = await testDispatch();
		expect(await t.ask("op1", read)).toMatchObject({ state: "done", output: { text: "old" } });
		expect(await readdir(`${t.settings.stateFolder}/journal`)).toEqual([]);
	});

	test("a change waits with its plan, and nothing has happened yet", async () => {
		const t = await testDispatch();
		expect(await t.ask("op1", write)).toMatchObject({
			state: "waiting",
			plan: { serverId: "server1", preview: { before: "old", after: "new" } },
		});
		expect(t.files.get("/srv/a")).toBe("old");
	});

	test("the server's own rule wins over the service's, both ways", async () => {
		const t = await testDispatch();
		t.state.policy = rules({ outcome: "never", kinds: ["file.write"] });
		t.state.service = rules({ outcome: "run", kinds: ["file.write"] });
		expect((await t.ask("op1", write))?.state).toBe("refused");
		t.state.policy = rules({ outcome: "run", kinds: ["file.write"] });
		t.state.service = rules({ outcome: "never", kinds: ["file.write"] });
		expect((await t.ask("op2", write))?.state).toBe("refused");
		expect(t.log.runs).toBe(0);
	});

	test("a change that both sides let run runs, and answers with its plan", async () => {
		const t = await testDispatch();
		t.state.policy = rules({ outcome: "run", kinds: ["file.write"] });
		t.state.service = t.state.policy;
		expect(await t.ask("op1", write)).toMatchObject({
			state: "done",
			undoable: true,
			plan: { operationId: "op1" },
		});
		expect(t.files.get("/srv/a")).toBe("new");
	});

	test("it decides again when the rows are counted", async () => {
		const plan: Omit<Draft, "rows"> = {
			summary: "Delete rows",
			preview: { type: "rows", table: "t", columns: [], key: [], changes: [], more: 0 },
			before: null,
			after: null,
			undoable: true,
		};
		const run = vi.fn();
		let rows = 50;
		const local: Runner = { look: vi.fn(), plan: async () => ({ ...plan, rows }), run };
		const t = await testDispatch({ local });
		t.state.policy = rules({ outcome: "run", kinds: ["database.*"], maxRows: 50 });
		t.state.service = t.state.policy;
		const remove: Operation = {
			kind: "database.delete",
			database: "shop",
			table: { schema: "public", name: "orders" },
			where: [{ column: "id", is: ">", value: 1 }],
		};
		expect((await t.ask("op1", remove))?.state).toBe("done");
		rows = 51;
		expect((await t.ask("op2", remove))?.state).toBe("waiting");
		rows = 1204;
		expect(reason(await t.ask("op3", remove))).toMatch(/1,000/);
		expect(run).toHaveBeenCalledTimes(1);
	});

	test("rows that a rule lets change add up for an hour, also at once and after a restart", async () => {
		const plan: Omit<Draft, "rows"> = {
			summary: "Change rows",
			preview: { type: "rows", table: "t", columns: [], key: [], changes: [], more: 0 },
			before: null,
			after: null,
			undoable: true,
		};
		let problem: Error | null = null;
		const run = vi.fn(async () => {
			if (problem) throw problem;
		});
		const local: Runner = { look: vi.fn(), plan: async () => ({ ...plan, rows: 20 }), run };
		const t = await testDispatch({ local });
		t.state.policy = rules({ outcome: "run", kinds: ["database.*"], maxRows: 50 });
		t.state.service = t.state.policy;
		const remove = (name: string): Operation => ({
			kind: "database.delete",
			database: "shop",
			table: { schema: "public", name },
			where: [{ column: "id", is: ">", value: 1 }],
		});
		// A refusal changed nothing, so it doesn't count.
		problem = new Refusal("The rows changed");
		expect((await t.ask("op0", remove("orders")))?.state).toBe("refused");
		problem = null;

		const ids = ["op1", "op2", "op3"];
		await Promise.all(ids.map((id) => t.ask(id, remove("orders"))));
		const states = () =>
			ids.map((id) => t.sent.find(({ operationId }) => operationId === id)?.answer.state).sort();
		expect(states()).toEqual(["done", "done", "waiting"]);
		expect((await t.ask("op4", remove("customers")))?.state).toBe("done");

		await t.restart();
		expect((await t.ask("op5", remove("orders")))?.state).toBe("waiting");
		t.time.now += 60 * 60 * 1000;
		expect((await t.ask("op6", remove("orders")))?.state).toBe("done");
	});

	test("nothing is allowed while paused, or when the rules can't be read", async () => {
		const t = await testDispatch();
		t.state.paused = true;
		expect(reason(await t.ask("op1", read))).toMatch(/paused/);
		t.state.paused = false;
		t.state.problem = "policy.json is missing";
		expect(reason(await t.ask("op2", read))).toMatch(/rules can't be read/);
	});

	test("the same id with another operation is ignored, and the first one stays", async () => {
		const t = await testDispatch();
		await t.ask("op1", write);
		const plan = t.plan();
		await t.ask("op1", { ...write, content: "evil" });
		expect(t.sent).toHaveLength(1);
		expect(t.lines.join()).toMatch(/second operation/);
		await t.approve(plan);
		expect(t.files.get("/srv/a")).toBe("new");
	});

	test("an id that is a path never reaches the disk", async () => {
		const t = await testDispatch();
		await t.ask("../../evil", write);
		expect(t.last()?.state).not.toBe("waiting");
		expect(await readdir(t.settings.stateFolder)).toEqual(["journal"]);
	});

	test("what can't be signed or is too large says so", async () => {
		const t = await testDispatch();
		t.files.set("/srv/a", "x".repeat(2_000_000));
		expect(await t.ask("op1", read)).toMatchObject({ state: "failed" });
		expect(reason(await t.ask("op2", write))).toMatch(/too large/);
		t.files.set("/srv/a", "\ud800");
		expect(await t.ask("op3", read)).toMatchObject({ state: "failed" });
	});

	test("a flood of questions runs a few at a time, and doesn't hold up an approval", async () => {
		let now = 0;
		let most = 0;
		const gate = Promise.withResolvers<void>();
		const local: Runner = {
			look: async () => {
				most = Math.max(most, ++now);
				await gate.promise;
				now--;
				return { type: "nothing" };
			},
			plan: vi.fn(),
			run: vi.fn(),
		};
		const t = await testDispatch({ local });
		await t.ask("change", write);
		const plan = t.plan();
		const schema: Operation = { kind: "database.schema", database: "shop" };
		const asked = Array.from({ length: 20 }, (_, index) => t.ask(`look${index}`, schema));
		await vi.waitFor(() => expect(now).toBe(4));
		expect((await t.approve(plan))?.state).toBe("done");
		gate.resolve();
		await Promise.all(asked);
		expect(most).toBe(4);
		expect(t.sent.filter(({ answer }) => answer.state === "done")).toHaveLength(21);
	});

	test("a look that hangs is given up on", async () => {
		const never = () => new Promise<never>(() => {});
		const helper: Runner = { look: never, plan: never, run: never };
		const t = await testDispatch({ helper, limits: { look: 20, change: 20 } });
		expect(await t.ask("op1", read)).toMatchObject({ state: "failed" });
	});
});

describe("approving", () => {
	test("runs exactly once, however often it is sent", async () => {
		const t = await testDispatch();
		await t.ask("op1", write);
		const approval = await approvalOf(t.plan(), t.phone, t.time.now);
		await Promise.all([t.approved("op1", approval), t.approved("op1", approval)]);
		await t.approved(
			"op1",
			await approvalOf(
				t.sent[0]?.answer.state === "waiting" ? t.sent[0].answer.plan : t.plan(),
				t.phone,
				t.time.now,
			),
		);
		expect(t.log.runs).toBe(1);
		expect(t.last()).toMatchObject({ state: "done", undoable: true });
		await t.restart();
		await t.approved("op1", approval);
		expect(t.log.runs).toBe(1);
	});

	test("24: refused a moment after five minutes, and when it claims more time", async () => {
		const t = await testDispatch();
		await t.ask("op1", write);
		const late = await approvalOf(t.plan(), t.phone, t.time.now);
		await t.ask("op2", write);
		const greedy = await approvalOf(t.plan(), t.phone, t.time.now, {
			expiresAt: t.time.now + 5 * 60 * 1000 + 1,
		});
		await t.approved("op2", greedy);
		expect(t.last()?.state).toBe("refused");
		t.time.now += 5 * 60 * 1000 + 1000;
		await t.approved("op1", late);
		expect(reason(t.last())).toMatch(/expired/);
		expect(t.log.runs).toBe(0);
	});

	test("26: refused without the key of a phone the owner accepted", async () => {
		const t = await testDispatch();
		const stranger = await newKeys();
		await t.ask("op1", write);
		expect(reason(await t.approve(t.plan(), {}, stranger))).toMatch(/hasn't accepted/);

		// Naming the accepted phone's key doesn't help either.
		await t.ask("op2", write);
		const forged = await approvalOf(t.plan(), stranger, t.time.now);
		await t.approved("op2", { ...forged, key: t.settings.devices[0]?.key ?? "" });
		expect(reason(t.last())).toMatch(/signature/);

		// Nor something else that the phone signed.
		await t.ask("op3", write);
		await t.approved("op3", await approvalOf(t.plan(), t.phone, t.time.now, {}, "hello"));
		expect(reason(t.last())).toMatch(/signature/);
		expect(t.log.runs).toBe(0);
	});

	test("refused for another plan, operation or server, and with a nonce used before", async () => {
		const t = await testDispatch();
		const wrong = [{ planHash: "0".repeat(64) }, { operationId: "other" }, { serverId: "server2" }];
		for (const [index, changes] of wrong.entries()) {
			await t.ask(`op${index}`, write);
			expect((await t.approve(t.plan(), changes))?.state).toBe("refused");
		}
		const nonce = crypto.randomUUID();
		await t.ask("a", write);
		expect((await t.approve(t.plan(), { nonce }))?.state).toBe("done");
		await t.ask("b", write);
		expect(reason(await t.approve(t.plan(), { nonce }))).toMatch(/used before/);
		expect(t.log.runs).toBe(1);
	});

	test("a phone removed since can't approve", async () => {
		const t = await testDispatch();
		await t.ask("op1", write);
		t.settings.devices = [];
		expect((await t.approve(t.plan()))?.state).toBe("refused");
	});

	test("the rules are asked again: a change of them, or a pause, stops it", async () => {
		const t = await testDispatch();
		await t.ask("op1", write);
		t.state.policy = rules({ outcome: "never", kinds: ["file.write"] });
		expect((await t.approve(t.plan()))?.state).toBe("refused");
		t.state.policy = rules();
		await t.ask("op2", write);
		t.state.policy = rules({ outcome: "approve", kinds: ["file.delete"] });
		expect(reason(await t.approve(t.plan()))).toMatch(/rules changed/);
		await t.ask("op3", write);
		t.state.paused = true;
		expect(reason(await t.approve(t.plan()))).toMatch(/paused/);
		expect(t.log.runs).toBe(0);
	});

	test("a critical one needs the command on the server", async () => {
		const t = await testDispatch();
		t.state.policy = rules({ outcome: "approve", kinds: ["file.write"], critical: true });
		await t.ask("op1", write);
		expect(reason(await t.approve(t.plan()))).toMatch(/airlock approve op1/);
		await t.ask("op2", write);
		await t.dispatch.checkLocalApprovals();
		expect(t.log.runs).toBe(0);
		const waiting = t.last();
		if (waiting?.state === "waiting") t.state.local.add(waiting.planHash);
		await t.dispatch.checkLocalApprovals();
		expect(t.last()?.state).toBe("done");
		await t.dispatch.checkLocalApprovals();
		expect(t.log.runs).toBe(1);
	});

	test("what was there changed since: nothing happens", async () => {
		const t = await testDispatch();
		await t.ask("op1", write);
		t.files.set("/srv/a", "someone else's");
		expect(reason(await t.approve(t.plan()))).toMatch(/changed since/);
		expect(t.files.get("/srv/a")).toBe("someone else's");
	});

	test("denied is final", async () => {
		const t = await testDispatch();
		await t.ask("op1", write);
		const plan = t.plan();
		await t.send({ type: "denied", operationId: "op1" });
		expect(t.last()?.state).toBe("refused");
		await t.approve(plan);
		expect(t.log.runs).toBe(0);
	});

	test("an operation nobody asked here is refused", async () => {
		const t = await testDispatch();
		await t.ask("op1", write);
		const approval = await approvalOf(t.plan(), t.phone, t.time.now);
		await t.approved("nope", approval);
		expect(reason(t.last())).toMatch(/no longer knows/);
	});

	test("a look can wait for a person too, and what it found stays off the disk", async () => {
		const t = await testDispatch();
		t.state.policy = rules({ outcome: "approve", kinds: ["file.read"] });
		await t.ask("op1", read);
		expect(t.plan().preview).toEqual({ type: "look" });
		t.files.set("/srv/a", "private words");
		expect(await t.approve(t.plan())).toMatchObject({ output: { text: "private words" } });
		const onDisk = await readFile(`${t.settings.stateFolder}/journal/op1.json`, "utf8");
		expect(onDisk).not.toContain("private words");
	});
});

describe("undoing", () => {
	test("goes the same way, with its own plan and approval, and only once", async () => {
		const t = await testDispatch();
		await t.ask("op1", write);
		await t.approve(t.plan());
		await t.send({ type: "received", answerTo: t.sent.at(-1)?.answerId });
		await t.restart();
		const undo: Operation = { kind: "undo", operationId: "op1" };
		await t.ask("op2", undo);
		expect(t.plan().preview).toMatchObject({ before: "new", after: "old" });
		expect(await t.approve(t.plan())).toMatchObject({ state: "done", undoable: false });
		expect(t.files.get("/srv/a")).toBe("old");
		expect((await t.ask("op3", undo))?.state).toBe("refused");
		expect(reason(await t.ask("op4", { kind: "undo", operationId: "op2" }))).toMatch(
			/nothing to undo/,
		);
	});

	test("is judged as the change it takes back", async () => {
		const t = await testDispatch();
		await t.ask("op1", write);
		await t.approve(t.plan());
		const undo: Operation = { kind: "undo", operationId: "op1" };
		t.state.policy = rules({ outcome: "approve", paths: ["/srv/**"], critical: true });
		await t.ask("op2", undo);
		expect(t.plan().decision.critical).toBe(true);
		t.state.policy = rules({ outcome: "never", paths: ["/srv/**"] });
		expect((await t.ask("op3", undo))?.state).toBe("refused");
	});
});

describe("after a crash", () => {
	test("30: what was started is reported, and never run again", async () => {
		const hanging = Promise.withResolvers<void>();
		const run = vi.fn(() => hanging.promise);
		const helper: Runner = {
			look: vi.fn(),
			plan: async () => ({
				summary: "Write",
				preview: { type: "file", path: "/srv/a", before: null, after: "new", mode: null },
				before: null,
				after: null,
				rows: null,
				undoable: true,
			}),
			run,
		};
		const t = await testDispatch({ helper });
		await t.ask("op1", write);
		const plan = t.plan();
		const approval = await approvalOf(plan, t.phone, t.time.now);
		void t.approved("op1", approval);
		await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));

		// The process dies here. The next one finds only what is on disk.
		await t.restart();
		expect(t.last()).toMatchObject({ state: "failed", message: expect.stringMatching(/may have/) });
		await t.approved("op1", approval);
		expect(run).toHaveBeenCalledTimes(1);
	});

	test("answers are offered until the service has them", async () => {
		const t = await testDispatch();
		await t.ask("op1", write);
		await t.approve(t.plan());
		await t.ask("op2", read);
		expect(t.dispatch.unanswered().map(({ operationId }) => operationId)).toEqual(["op1", "op2"]);
		await t.restart();
		const [left, ...others] = t.dispatch.unanswered();
		expect(others).toEqual([]);
		expect(left).toMatchObject({ operationId: "op1", answer: { state: "done" } });
		await t.send({ type: "received", answerTo: left?.answerId });
		expect(t.dispatch.unanswered()).toEqual([]);
		await t.restart();
		expect(t.dispatch.unanswered()).toEqual([]);
	});

	test("the record is on disk before anything changes, and without it nothing does", async () => {
		const t = await testDispatch();
		await t.ask("op1", write);
		const plan = t.plan();
		const { rename } = await import("node:fs/promises");
		const folder = `${t.settings.stateFolder}/journal`;
		await rename(folder, `${folder}-gone`);
		await t.approve(plan);
		expect(t.log.runs).toBe(0);
		expect(t.last()?.state).toBe("failed");
	});

	test("an error that isn't a refusal says failed", async () => {
		const t = await testDispatch();
		await t.ask("op1", { ...write, path: "/srv/b" });
		vi.spyOn(t.files, "set").mockImplementation(() => {
			throw new Error("The disk is broken");
		});
		expect(await t.approve(t.plan())).toEqual({ state: "failed", message: "The disk is broken" });
		expect(new Refusal("x")).toBeInstanceOf(Error);
	});
});
