import { chmod, lstat, mkdir, open as openFile, readFile, unlink } from "node:fs/promises";
import { connect, createServer, type Server, type Socket } from "node:net";
import { join as joinPath } from "node:path";
import { z } from "zod";
import { canonical, type Json } from "../../src/gate/canonical.ts";
import { open, openApproval, planSchema } from "../../src/gate/envelope.ts";
import { policyHash } from "../../src/gate/evaluate.ts";
import { MAX_AGE, type Plan, type ToServer } from "../../src/gate/messages.ts";
import { KINDS, operationSchema } from "../../src/gate/operations.ts";
import type { Decision, Policy } from "../../src/gate/policy.ts";
import { hashOf } from "../../src/gate/sign.ts";
import { judge } from "./dispatch.ts";
import { type Context, type Draft, Refusal, type Settings } from "./executor.ts";
import { type HelperRequest, type HelperResponse, MAX_LINE } from "./helper-client.ts";
import { KEEP_FOR } from "./journal.ts";
import { approvedLocally, type Folders, isPaused, writeWhole } from "./local.ts";
import { type Executors, runnerFor } from "./registry.ts";
import { isSafeId, pruneRestorePoints, restorePointsIn, syncFolder } from "./restore.ts";
import { readPolicy, readSettings } from "./settings.ts";

/**
 * The part that runs as root, because files and Docker need it. It believes nothing the connector says:
 * it checks the service's signature, the rules, the plan and the approval again, from its own copies and
 * from files that only root can write. So whoever takes over the connector's user still can't make it do
 * anything that a rule or a person didn't allow.
 */

const requestSchema = z.strictObject({
	action: z.enum(["look", "plan", "run"]),
	ask: z.unknown(),
	plan: planSchema.nullable(),
	approval: z.unknown(),
});
/** What the helper keeps of a change it planned, in its own folder. */
const recordSchema = z.object({
	operation: operationSchema,
	/** Hash of the draft it made. A plan that says anything else isn't run. */
	draft: z.string(),
	plannedAt: z.number(),
});
type Record = z.output<typeof recordSchema>;
type Ask = Extract<ToServer, { type: "ask" }>;

const LOOK_TIME = 30_000;
const CHANGE_TIME = 60_000;
/** A connection has this long to say what it wants. */
const ASK_TIME = 10_000;
const MAX_CONNECTIONS = 32;

const draftHash = ({ summary, preview, before, after, rows, undoable }: Draft) =>
	hashOf({ summary, preview, before, after, rows, undoable } as Json);

export type HelperOptions = {
	at: Folders;
	/** Read again for every question, so that a removed phone or a new rule counts at once. */
	settings?: () => Promise<Settings>;
	policy?: () => ReturnType<typeof readPolicy>;
	executors: Executors;
	/** Whose files count as the owner's. Root, except when trying it out. */
	trust?: number;
	now?: () => number;
};

/** Answers one question. Throws `Refusal` for whatever must not happen. */
export function helperFor({
	at,
	settings = () => readSettings(at.config),
	policy = () => readPolicy(at.config),
	executors,
	trust = 0,
	now = Date.now,
}: HelperOptions) {
	// The helper does only what needs root. The rest isn't here, whoever asks.
	const own = Object.fromEntries(
		Object.entries(executors).filter(([kind]) => KINDS[kind as keyof typeof KINDS].helper),
	) as Executors;
	const runner = runnerFor(own);
	const restorePoints = restorePointsIn(joinPath(at.helper, "restore"));
	const plans = joinPath(at.helper, "plans");
	const started = joinPath(at.helper, "started");

	const recordOf = async (operationId: string): Promise<Record | null> => {
		if (!isSafeId(operationId)) throw new Refusal("That isn't an operation's id");
		const text = await readFile(joinPath(plans, `${operationId}.json`), "utf8").catch(
			(error: NodeJS.ErrnoException) => {
				if (error.code === "ENOENT") return null;
				throw error;
			},
		);
		return text === null ? null : recordSchema.parse(JSON.parse(text));
	};

	/** The service's message, if it is really the service's and for this server. */
	const openAsk = async (
		message: unknown,
		{ workspaceKey, serverId }: Settings,
		fresh: boolean,
	) => {
		const issuedAt = (message as { body?: { issuedAt?: unknown } } | null)?.body?.issuedAt;
		const opened = await open("to-server", message, {
			publicKey: workspaceKey,
			serverId,
			// With an approval the message may be older than five minutes. The approval's own time counts then.
			now: !fresh && typeof issuedAt === "number" ? Math.min(issuedAt, now()) : now(),
			// The connector keeps the order of messages. What matters here, running once, is `start` below.
			seen: () => true,
		});
		if (!opened.ok) throw new Refusal(`The service's message doesn't count: ${opened.reason}`);
		if (opened.body.type !== "ask") throw new Refusal("The service's message asks for nothing");
		return opened.body as Ask;
	};

	const decide = async (ask: Ask, server: Policy, rows: number | null): Promise<Decision> => {
		const facts = { now: now(), rows };
		if (ask.operation.kind !== "undo") return judge(server, ask.policy, ask.operation, null, facts);
		const original = await recordOf(ask.operation.operationId);
		if (!original) throw new Refusal("The helper didn't make the change that this would undo");
		return judge(server, ask.policy, ask.operation, original.operation, facts);
	};

	/** Writes down that this operation starts, before it does. It never starts a second time. */
	const start = async (operationId: string) => {
		await mkdir(started, { recursive: true, mode: 0o700 });
		const handle = await openFile(joinPath(started, operationId), "wx", 0o600).catch(
			(error: NodeJS.ErrnoException) => {
				if (error.code === "EEXIST") throw new Refusal("That operation was started before");
				throw error;
			},
		);
		try {
			await handle.sync();
		} finally {
			await handle.close();
		}
		await syncFolder(started);
	};

	/** Whether a person approved exactly this plan: on this server, or by phone where that is enough. */
	const isApproved = async (plan: Plan, approval: unknown, critical: boolean, phones: Settings) => {
		const planHash = await hashOf(plan as Json);
		const { operationId, serverId } = plan;
		if (await approvedLocally(at, { operationId, planHash, now: now() }, trust)) return true;
		if (!approval) return false;
		if (critical) {
			throw new Refusal(`This needs approval on the server itself: airlock approve ${operationId}`);
		}
		const key = (approval as { key?: unknown }).key;
		const device = phones.devices.find((one) => one.key === key);
		if (!device) throw new Refusal("That phone isn't one this server's owner accepted");
		const opened = await openApproval(approval, {
			publicKey: device.publicKey,
			serverId,
			operationId,
			planHash,
			now: now(),
		});
		if (!opened.ok) throw new Refusal(`The approval doesn't count: ${opened.reason}`);
		return true;
	};

	const samePlan = async (plan: Plan, ask: Ask, serverId: string, server: Policy) => {
		if (plan.operationId !== ask.operationId || plan.serverId !== serverId) {
			throw new Refusal("The plan is for another operation");
		}
		if (canonical(plan.operation as Json) !== canonical(ask.operation as Json)) {
			throw new Refusal("The plan isn't what the service asked for");
		}
		if (plan.policyHash !== (await policyHash(server, ask.policy))) {
			throw new Refusal("The rules changed since this was planned. Ask again");
		}
	};

	return async ({ action, ask: message, plan, approval }: HelperRequest): Promise<unknown> => {
		if (isPaused(at)) throw new Refusal("This server is paused. Its owner can run: airlock resume");
		const [phones, { policy: server, problem }] = await Promise.all([settings(), policy()]);
		if (problem) throw new Refusal("The server's own rules can't be read, so nothing is allowed");
		// An unapproved run was planned moments ago, so its message must still be fresh as well.
		const planned = action === "run" || (action === "look" && plan !== null);
		const ask = await openAsk(message, phones, !planned);
		const { operation, operationId } = ask;
		if (!isSafeId(operationId)) throw new Refusal("That isn't an operation's id");
		if (!KINDS[operation.kind].helper) throw new Refusal(`The helper doesn't do ${operation.kind}`);
		if ((action === "look") === KINDS[operation.kind].changes) {
			throw new Refusal(`${operation.kind} can't be asked for in this way`);
		}

		const context: Context = {
			operationId,
			settings: { ...phones, stateFolder: at.helper },
			restorePoints,
			signal: AbortSignal.timeout(action === "look" ? LOOK_TIME : CHANGE_TIME),
		};
		const allowed = async (rows: number | null) => {
			const decision = await decide(ask, server, rows);
			if (decision.outcome === "never") throw new Refusal(decision.reason);
			return decision;
		};

		if (action === "look") {
			const decision = await allowed(null);
			if (plan) {
				await samePlan(plan, ask, phones.serverId, server);
				if (!(await isApproved(plan, approval, decision.critical, phones))) {
					throw new Refusal("Nobody approved this");
				}
				await start(operationId);
			} else if (decision.outcome !== "run") throw new Refusal(decision.reason);
			return runner.look(operation, context);
		}

		if (action === "plan") {
			await allowed(null);
			const earlier = await recordOf(operationId);
			if (earlier && canonical(earlier.operation as Json) !== canonical(operation as Json)) {
				throw new Refusal("That id belongs to another operation");
			}
			const draft = await runner.plan(operation, context);
			await allowed(draft.rows);
			const record: Record = { operation, draft: await draftHash(draft), plannedAt: now() };
			await mkdir(plans, { recursive: true, mode: 0o700 });
			await writeWhole(joinPath(plans, `${operationId}.json`), JSON.stringify(record), 0o600);
			return draft;
		}

		if (!plan) throw new Refusal("There is no plan to run");
		await samePlan(plan, ask, phones.serverId, server);
		const record = await recordOf(operationId);
		// The person read this plan, so it has to be the one made here, word for word.
		if (
			!record ||
			canonical(record.operation as Json) !== canonical(operation as Json) ||
			record.draft !== (await draftHash(plan))
		) {
			throw new Refusal("The helper didn't make this plan");
		}
		const decision = await allowed(plan.rows);
		if (!(await isApproved(plan, approval, decision.critical, phones))) {
			if (decision.outcome !== "run") throw new Refusal("Nobody approved this");
			if (now() - record.plannedAt > MAX_AGE) throw new Refusal("The plan is too old. Ask again");
		}
		await start(operationId);
		await runner.run(operation, plan, context);
		return null;
	};
}

/** Forgets what is too old to undo. A plan goes before the note that it was started, so it can't run again. */
export async function pruneHelper(at: Folders, now: number) {
	for (const name of ["plans", "restore", "started"]) {
		await pruneRestorePoints(joinPath(at.helper, name), now - KEEP_FOR);
	}
}

/** Reads one line, and gives up on whoever sends too much or takes too long. */
function readLine(socket: Socket) {
	return new Promise<string>((resolve, reject) => {
		const parts: Buffer[] = [];
		let size = 0;
		const timer = setTimeout(() => reject(new Error("Too slow")), ASK_TIME);
		const finish = (act: () => void) => {
			clearTimeout(timer);
			socket.off("data", read);
			act();
		};
		const read = (part: Buffer) => {
			const end = part.indexOf(10);
			size += part.length;
			if (size > MAX_LINE) return finish(() => reject(new Error("Too long")));
			parts.push(end < 0 ? part : part.subarray(0, end));
			if (end >= 0) finish(() => resolve(Buffer.concat(parts).toString("utf8")));
		};
		socket.on("data", read);
		socket.on("close", () => finish(() => reject(new Error("Gone"))));
	});
}

/**
 * Listens on a socket that only root and the connector's group can open. `log` gets a line for every
 * refusal, without the contents of anything.
 */
export async function serveHelper(
	options: HelperOptions,
	log: (line: string) => void,
): Promise<Server> {
	const answer = helperFor(options);
	const { socket: path } = options.at;
	await mkdir(options.at.helper, { recursive: true, mode: 0o700 });

	const respond = async (text: string): Promise<HelperResponse> => {
		let about = "a request";
		try {
			let value: unknown;
			try {
				value = JSON.parse(text);
			} catch {
				throw new Refusal("That isn't a request the helper knows");
			}
			const parsed = requestSchema.safeParse(value);
			if (!parsed.success) throw new Refusal("That isn't a request the helper knows");
			about = parsed.data.action;
			return { ok: true, result: await answer(parsed.data) };
		} catch (error) {
			const message = error instanceof Error ? error.message : "It failed";
			const refused = error instanceof Refusal;
			log(`${refused ? "Refused" : "Failed"} ${about}: ${message}`);
			return { ok: false, refused, message };
		}
	};

	const server = createServer({ allowHalfOpen: true }, async (socket) => {
		socket.on("error", () => {});
		try {
			socket.end(JSON.stringify(await respond(await readLine(socket))));
		} catch {
			socket.destroy();
		}
	});
	server.maxConnections = MAX_CONNECTIONS;

	const prune = () =>
		pruneHelper(options.at, Date.now()).catch((error: Error) => log(error.message));
	await prune();
	const daily = setInterval(prune, 24 * 60 * 60 * 1000);
	server.on("close", () => clearInterval(daily));

	await removeStale(path);
	// The socket must never be open to others, not even for a moment before `chmod`.
	const before = process.umask(0o117);
	try {
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(path, resolve);
		});
	} finally {
		process.umask(before);
	}
	await chmod(path, 0o660);
	return server;
}

/** Removes the socket of a helper that is gone. Refuses to push aside one that still answers. */
async function removeStale(path: string) {
	const found = await lstat(path).catch(() => null);
	if (!found) return;
	if (!found.isSocket()) throw new Error(`${path} is in the way, and isn't a socket`);
	const alive = await new Promise<boolean>((resolve) => {
		const probe = connect(path, () => {
			probe.destroy();
			resolve(true);
		});
		probe.on("error", () => resolve(false));
	});
	if (alive) throw new Error("A helper is already running on this server");
	await unlink(path);
}
