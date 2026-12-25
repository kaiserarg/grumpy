import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Json } from "../../src/gate/canonical.ts";
import { seal } from "../../src/gate/envelope.ts";
import { policyHash } from "../../src/gate/evaluate.ts";
import type { Approval, Plan } from "../../src/gate/messages.ts";
import { type Operation, operationSchema } from "../../src/gate/operations.ts";
import type { Policy } from "../../src/gate/policy.ts";
import { hashOf, keyId, type Signed, sign } from "../../src/gate/sign.ts";
import type { Work } from "../src/dispatch.ts";
import { Refusal, type Settings } from "../src/executor.ts";
import { serveHelper } from "../src/helper.ts";
import { helperClient } from "../src/helper-client.ts";
import type { Ask } from "../src/journal.ts";
import { approveLocally, folders } from "../src/local.ts";
import { fakeExecutors, testContext } from "./fakes.ts";
import { approvalOf, newKeys, rules, type TestKeys } from "./service.ts";

const me = process.getuid?.() ?? 0;
const closing: (() => void)[] = [];
afterEach(() => {
	for (const close of closing.splice(0)) close();
});

const write = (path = "/srv/a", content = "new"): Operation => ({
	kind: "file.write",
	path,
	content,
});

/** A real helper behind a real socket, with files in memory, and everyone's keys to attack it with. */
async function start() {
	const { settings, context } = await testContext();
	const at = folders({ AIRLOCK_CONFIG: settings.stateFolder, AIRLOCK_STATE: settings.stateFolder });
	const { files, executors, log } = fakeExecutors(new Map([["/srv/a", "old"]]));
	const workspace = await newKeys();
	const phone = await newKeys();
	settings.workspaceKey = workspace.publicKey;
	settings.devices = [
		{ key: await keyId(phone.publicKey), publicKey: phone.publicKey, name: "Phone" },
	];
	const state = {
		now: 1_790_000_000_000,
		policy: rules(),
		service: rules(),
		problem: null as string | null,
	};
	const lines: string[] = [];
	const options = {
		at,
		settings: async (): Promise<Settings> => settings,
		policy: async () => ({ policy: state.policy, problem: state.problem }),
		executors,
		trust: me,
		now: () => state.now,
	};
	const serve = async () => {
		const server = await serveHelper(options, (line) => lines.push(line));
		closing.push(() => server.close());
		return server;
	};
	let server = await serve();
	const client = helperClient(at.socket);
	let seq = 0;
	const askFor = async (
		operationId: string,
		operation: Operation,
		{ keys = workspace, serverId = "server1", policy = state.service as Policy } = {},
	) => {
		const { body } = JSON.parse(
			await seal(
				"to-server",
				{
					type: "ask",
					operationId: "op",
					operation: operationSchema.parse(operation),
					policy,
					askedBy: "Agent",
				},
				{ serverId, seq: ++seq, now: state.now, keys },
			),
		) as Signed<Ask>;
		// Signed again, because `seal` refuses an id that a hostile service would send.
		return sign("to-server", { ...body, operationId }, keys);
	};
	const work = (ask: Signed<Ask>, plan: Plan | null, approval: Signed<Approval> | null): Work => ({
		...context,
		operationId: ask.body.operationId,
		ask,
		plan,
		approval,
	});
	const self = {
		at,
		client,
		files,
		lines,
		log,
		phone,
		settings,
		state,
		workspace,
		askFor,
		restart: async () => {
			await new Promise((resolve) => server.close(resolve));
			server = await serve();
		},
		look: (ask: Signed<Ask>, plan: Plan | null = null, approval: Signed<Approval> | null = null) =>
			client.look(ask.body.operation, work(ask, plan, approval)),
		plan: async (ask: Signed<Ask>): Promise<Plan> => {
			const draft = await client.plan(ask.body.operation, work(ask, null, null));
			return self.planOf(ask, draft);
		},
		planOf: async (
			ask: Signed<Ask>,
			draft: Pick<Plan, "summary" | "preview" | "before" | "after" | "rows" | "undoable">,
		): Promise<Plan> => ({
			v: 1,
			operationId: ask.body.operationId,
			serverId: "server1",
			operation: ask.body.operation,
			policyHash: await policyHash(state.policy, ask.body.policy),
			decision: { outcome: "approve", critical: false, reason: "It waits", ruleId: null },
			...draft,
			createdAt: state.now,
		}),
		run: (ask: Signed<Ask>, plan: Plan, approval: Signed<Approval> | null) =>
			client.run(ask.body.operation, plan, work(ask, plan, approval)),
		approval: (plan: Plan, changes: Partial<Approval> = {}, by: TestKeys = phone) =>
			approvalOf(plan, by, state.now, changes),
	};
	return self;
}
const refused = (work: Promise<unknown>, reason: string | RegExp) =>
	Promise.all([expect(work).rejects.toThrow(reason), expect(work).rejects.toBeInstanceOf(Refusal)]);

describe("what the helper does", () => {
	it("looks, plans, runs what a phone approved, and undoes it", async () => {
		const h = await start();
		expect(
			await h.look(
				await h.askFor("look1", operationSchema.parse({ kind: "file.read", path: "/srv/a" })),
			),
		).toMatchObject({ text: "old" });
		const ask = await h.askFor("op1", write());
		const plan = await h.plan(ask);
		expect(h.files.get("/srv/a")).toBe("old");
		// People take longer than the service's message lasts.
		h.state.now += 60 * 60 * 1000;
		await h.run(ask, plan, await h.approval(plan));
		expect(h.files.get("/srv/a")).toBe("new");

		const undo = await h.askFor("op2", { kind: "undo", operationId: "op1" });
		const back = await h.plan(undo);
		await refused(h.run(undo, back, null), "Nobody approved this");
		await h.run(undo, back, await h.approval(back));
		expect(h.files.get("/srv/a")).toBe("old");
	});
	it("runs without asking only if both sides have a rule for it, and only while that is fresh", async () => {
		const h = await start();
		const free = rules({ outcome: "run", kinds: ["file.*"] });
		h.state.service = free;
		const alone = await h.askFor("op1", write());
		await refused(h.run(alone, await h.plan(alone), null), "Nobody approved this");
		h.state.policy = free;
		const ask = await h.askFor("op2", write());
		await h.run(ask, await h.plan(ask), null);
		expect(h.log.runs).toBe(1);
		const late = await h.askFor("op3", write("/srv/a", "later"));
		const plan = await h.plan(late);
		h.state.now += 6 * 60 * 1000;
		await refused(h.run(late, plan, null), "too old");
	});
	it("opens its socket only to its user and group, and doesn't push a running helper aside", async () => {
		const h = await start();
		expect((await stat(h.at.socket)).mode & 0o777).toBe(0o660);
		expect((await stat(h.at.helper)).mode & 0o777).toBe(0o700);
		await expect(serveHelper({ at: h.at, executors: {} }, () => {})).rejects.toThrow(
			"already running",
		);
	});
});

describe("whoever takes over the connector's user", () => {
	it("can't ask for anything the service didn't sign for this server", async () => {
		const h = await start();
		const other = await newKeys();
		await refused(h.plan(await h.askFor("op1", write(), { keys: other })), "signature");
		await refused(
			h.plan(await h.askFor("op1", write(), { serverId: "server2" })),
			"another server",
		);
		const ask = await h.askFor("op1", write());
		const changed = { ...ask, body: { ...ask.body, operation: write("/srv/b") } };
		await refused(h.plan(changed), "signature");
		h.state.now += 6 * 60 * 1000;
		await refused(h.plan(ask), "expired");
	});
	it("can't run a change without an approval, or with somebody else's", async () => {
		const h = await start();
		const ask = await h.askFor("op1", write());
		const plan = await h.plan(ask);
		await refused(h.run(ask, plan, null), "Nobody approved this");
		await refused(h.run(ask, plan, await h.approval(plan, {}, await newKeys())), "accepted");
		const forged = {
			...(await h.approval(plan, {}, await newKeys())),
			key: h.settings.devices[0]?.key ?? "",
		};
		await refused(h.run(ask, plan, forged), "signature");
		await refused(
			h.run(ask, plan, await h.approval(plan, { serverId: "server2" })),
			"another server",
		);
		const old = await h.approval(plan);
		h.state.now += 5 * 60 * 1000 + 1000;
		await refused(h.run(ask, plan, old), "expired");
		expect(h.log.runs).toBe(0);
	});
	it("can't show a person one plan and run another", async () => {
		const h = await start();
		const ask = await h.askFor("op1", write("/srv/a", "bad"));
		const plan = await h.plan(ask);
		const harmless = { ...plan, preview: { ...plan.preview, after: "fine" } } as Plan;
		await refused(h.run(ask, harmless, await h.approval(harmless)), "didn't make this plan");
		await refused(h.run(ask, plan, await h.approval(harmless)), "another plan");
		const elsewhere = { ...plan, operation: write("/srv/b", "bad") };
		await refused(h.run(ask, elsewhere, await h.approval(elsewhere)), "isn't what the service");
		const second = await h.askFor("op2", write("/srv/a", "bad"));
		await refused(h.run(second, plan, await h.approval(plan)), "another operation");
		expect(h.log.runs).toBe(0);
	});
	it("can't use an approval twice, not even after a restart", async () => {
		const h = await start();
		const ask = await h.askFor("op1", write());
		const plan = await h.plan(ask);
		const approval = await h.approval(plan);
		const both = await Promise.allSettled([h.run(ask, plan, approval), h.run(ask, plan, approval)]);
		expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
		h.files.set("/srv/a", "old");
		await h.restart();
		await refused(h.run(ask, plan, approval), "started before");
		expect(h.log.runs).toBe(1);
	});
	it("can't ask for what the helper isn't for, or in the wrong way", async () => {
		const h = await start();
		const operation = operationSchema.parse({
			kind: "database.read",
			database: "shop",
			sql: "select 1",
		});
		await refused(h.look(await h.askFor("op1", operation)), "The helper doesn't do database.read");
		await refused(h.look(await h.askFor("op2", write())), "can't be asked for in this way");
		const { body } = await h.askFor("op3", write());
		const outside = await sign("to-server", { ...body, operationId: "../../x" }, h.workspace);
		await refused(h.plan(outside as Signed<Ask>), "isn't a message we know");
	});
	it("can't approve a critical operation, but the owner can", async () => {
		const h = await start();
		h.state.policy = rules({ outcome: "approve", critical: true });
		const ask = await h.askFor("op1", write());
		const plan = await h.plan(ask);
		await refused(h.run(ask, plan, await h.approval(plan)), "airlock approve op1");
		const planHash = await hashOf(plan as unknown as Json);
		await approveLocally(h.at, { operationId: "op1", planHash, now: h.state.now });
		await h.run(ask, plan, null);
		expect(h.log.runs).toBe(1);
	});
	it("gets nothing for a broken line, and can't fill the memory", async () => {
		const h = await start();
		const send = (text: string) =>
			new Promise<string>((resolve) => {
				let got = "";
				const socket = connect(h.at.socket, () => socket.write(text));
				socket.on("data", (part) => {
					got += part;
				});
				socket.on("error", () => {});
				socket.on("close", () => resolve(got));
			});
		expect(await send("not json\n")).toContain("isn't a request");
		expect(await send('{"action":"shell","ask":null,"plan":null,"approval":null}\n')).toContain(
			"isn't a request",
		);
		expect(await send("x".repeat(9 * 1024 * 1024))).toBe("");
		expect(await send("{}\n")).toContain("isn't a request");
	});
});

describe("the server's own rules", () => {
	it("say never, whatever the service allows and a phone approves", async () => {
		const h = await start();
		h.state.service = rules({ outcome: "run" });
		const ask = await h.askFor("op1", write());
		const plan = await h.plan(ask);
		h.state.policy = rules({ outcome: "never", kinds: ["file.write"] });
		await refused(h.run(ask, plan, await h.approval(plan)), /./);
		await refused(h.plan(await h.askFor("op2", write())), /./);
		expect(h.log.runs).toBe(0);
	});
	it("can't be written through the service, which is refused and logged", async () => {
		const h = await start();
		h.state.service = rules({ outcome: "run" });
		h.state.policy = rules({ outcome: "run" });
		const ask = await h.askFor("op1", write("/etc/airlock/policy.json", "{}"));
		await refused(h.plan(ask), "protected");
		expect(h.lines.at(-1)).toMatch(/^Refused plan: .*policy\.json is protected/);
		expect(h.files.has("/etc/airlock/policy.json")).toBe(false);
	});
	it("end a plan when they change, and allow nothing when they can't be read", async () => {
		const h = await start();
		const ask = await h.askFor("op1", write());
		const plan = await h.plan(ask);
		h.state.policy = rules({ outcome: "approve", kinds: ["file.*"] });
		await refused(h.run(ask, plan, await h.approval(plan)), "rules changed");
		h.state.problem = "broken";
		await refused(h.plan(await h.askFor("op2", write())), "can't be read");
	});
	it("can make a look wait, which then runs once", async () => {
		const h = await start();
		h.state.policy = rules({ outcome: "approve", kinds: ["file.read"] });
		const ask = await h.askFor("op1", operationSchema.parse({ kind: "file.read", path: "/srv/a" }));
		await refused(h.look(ask), /./);
		const plan = await h.planOf(ask, {
			summary: "Read a file",
			preview: { type: "look" },
			before: null,
			after: null,
			rows: null,
			undoable: false,
		});
		await refused(h.look(ask, plan, null), "Nobody approved this");
		const approval = await h.approval(plan);
		expect(await h.look(ask, plan, approval)).toMatchObject({ text: "old" });
		await refused(h.look(ask, plan, approval), "started before");
	});
	it("count for nothing while the server is paused", async () => {
		const h = await start();
		const ask = await h.askFor("op1", write());
		const plan = await h.plan(ask);
		await mkdir(h.at.config, { recursive: true });
		await writeFile(h.at.pausedFile, "");
		await refused(h.run(ask, plan, await h.approval(plan)), "paused");
		expect(await readdir(join(h.at.helper, "plans"))).toEqual(["op1.json"]);
	});
});

it("says that it isn't running, when it isn't", async () => {
	const h = await start();
	for (const close of closing.splice(0)) close();
	await refused(h.plan(await h.askFor("op1", write())), "isn't running");
});
