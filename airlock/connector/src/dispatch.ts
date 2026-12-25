import { canonical, type Json } from "../../src/gate/canonical.ts";
import { openApproval } from "../../src/gate/envelope.ts";
import { join, policyHash } from "../../src/gate/evaluate.ts";
import type { Answer, Approval, Plan, ToServer } from "../../src/gate/messages.ts";
import { KINDS, type Operation } from "../../src/gate/operations.ts";
import {
	type Decision,
	type Facts,
	type Policy,
	stricter,
	UNASKED_TIME,
} from "../../src/gate/policy.ts";
import { hashOf, type Signed } from "../../src/gate/sign.ts";
import {
	type Context,
	type Draft,
	Refusal,
	type RestorePoints,
	type Settings,
} from "./executor.ts";
import type { Ask, Entry, Journal, Unasked } from "./journal.ts";
import type { Runner } from "./registry.ts";

/** What a runner gets, with the signed proof that the root helper checks for itself. */
export type Work = Context & {
	ask: Signed<Ask>;
	/** Null when a rule let it run, or when it was approved with a command on this server. */
	approval: Signed<Approval> | null;
	/** Null while planning, and for a look that didn't have to wait. */
	plan: Plan | null;
};

export type Answered = { operationId: string; answerId: string; answer: Answer };

export type DispatchOptions = {
	/** Read again each time, so that removing a phone or changing a rule holds at once. */
	settings: () => Promise<Settings>;
	policy: () => Promise<{ policy: Policy; problem: string | null }>;
	paused: () => Promise<boolean>;
	/** Whether the owner approved exactly this plan with a command on this server. */
	localApproval: (operationId: string, planHash: string, now: number) => Promise<boolean>;
	journal: Journal;
	restorePoints: RestorePoints;
	/** For what the connector's own user may do, and for what only the root helper may. */
	local: Runner<Work>;
	helper: Runner<Work> | null;
	now: () => number;
	/** Called with every answer once it is safe to send. */
	onAnswer: (answered: Answered) => void;
	log: (line: string) => void;
	/** How long looks and changes may take, in milliseconds. */
	limits?: { look: number; change: number };
};

/** The most an answer may take, in bytes. The service closes the connection at 2 MB. */
const MAX_ANSWER = 1_500_000;
export const UNKNOWN_RESULT =
	"The server stopped while this was running, so it may have happened. Look before trying again";

const no = (reason: string): Decision => ({
	outcome: "never",
	critical: false,
	reason,
	ruleId: null,
});

/** Decides with both sets of rules. An undo is judged as the change it takes back, too. */
export function judge(
	serverPolicy: Policy,
	servicePolicy: Policy,
	operation: Operation,
	original: Operation | null,
	facts: Facts,
): Decision {
	const decision = join(serverPolicy, servicePolicy, operation, facts);
	return original
		? stricter(decision, join(serverPolicy, servicePolicy, original, facts))
		: decision;
}

/** Whether a phone this server's owner accepted signed exactly this plan, just now. */
export async function checkApproval(
	approval: Signed<Approval>,
	{ settings, plan, now }: { settings: Settings; plan: Plan; now: number },
): Promise<{ ok: true; nonce: string } | { ok: false; reason: string }> {
	if (plan.decision.critical) {
		return {
			ok: false,
			reason: `This one needs "airlock approve ${plan.operationId}" on the server itself`,
		};
	}
	const device = settings.devices.find(({ key }) => key === approval.key);
	if (!device) {
		return {
			ok: false,
			reason: "This server's owner hasn't accepted the phone that approved this",
		};
	}
	const opened = await openApproval(approval, {
		publicKey: device.publicKey,
		serverId: settings.serverId,
		operationId: plan.operationId,
		planHash: await hashOf(plan as unknown as Json),
		now,
	});
	return opened.ok
		? { ok: true, nonce: opened.body.nonce }
		: { ok: false, reason: `The approval can't be used. ${opened.reason}` };
}

/** Lets a few things go on at once. The others wait their turn, first come first served. */
class Lane {
	#free: number;
	#waiting: (() => void)[] = [];
	constructor(places: number) {
		this.#free = places;
	}
	async run(work: () => Promise<void>) {
		if (this.#free > 0) this.#free--;
		else await new Promise<void>((resolve) => this.#waiting.push(resolve));
		try {
			await work();
		} finally {
			const next = this.#waiting.shift();
			if (next) next();
			else this.#free++;
		}
	}
}
/** An agent that asks for a hundred things at once must not open a hundred connections to a database. */
const AT_ONCE = 4;

class TooSlow extends Error {}

/** Gives up waiting after `ms`. What was started may still go on. */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
	const { promise, reject } = Promise.withResolvers<never>();
	const timer = setTimeout(() => reject(new TooSlow("It took too long")), ms);
	return Promise.race([work, promise]).finally(() => clearTimeout(timer));
}

const textOf = (error: unknown) => (error instanceof Error ? error.message : "It failed");
/** Names the table whose rows an operation changes, or null. */
const tableOf = (operation: Operation) =>
	"table" in operation
		? canonical([operation.database, operation.table.schema, operation.table.name])
		: null;
const isLook = (operation: Operation) => !KINDS[operation.kind].changes;

/** Decides on what the service asks and does it. Messages must be opened and checked before they get here. */
export class Dispatch {
	#options: DispatchOptions;
	/** Looks that ran at once: never on disk, and gone when the service has the answer. */
	#looks = new Map<string, Answered & { operationHash: string }>();
	/** Answers about operations this server doesn't know. */
	#loose = new Map<string, Answered>();
	/** The last thing going on for each operation, so that no two messages act on one at the same time. */
	#busy = new Map<string, Promise<void>>();
	/** Apart, so that what agents ask for never holds up what a person approved. */
	#asked = new Lane(AT_ONCE);
	#approvals = new Lane(AT_ONCE);

	/** Rows that rules let change without asking, by operation. */
	#unasked = new Map<string, Unasked>();

	private constructor(options: DispatchOptions) {
		this.#options = options;
		for (const { operationId, unasked } of options.journal.all()) {
			if (unasked) this.#unasked.set(operationId, unasked);
		}
	}

	/** Anything that was started before a crash is reported, and never started again. */
	static async open(options: DispatchOptions) {
		const dispatch = new Dispatch(options);
		for (const entry of options.journal.all()) {
			if (entry.state !== "started") continue;
			await dispatch.#finish(entry, { state: "failed", message: UNKNOWN_RESULT });
		}
		return dispatch;
	}

	/** All answers the service hasn't confirmed yet, for after a reconnect. */
	unanswered(): Answered[] {
		const entries = this.#options.journal
			.all()
			.filter((entry) => !entry.received)
			.sort((a, b) => a.updatedAt - b.updatedAt)
			.flatMap(answered);
		return [...entries, ...this.#looks.values(), ...this.#loose.values()];
	}

	/** Resolves when the message has been dealt with. Different operations go on side by side. */
	receive(message: Signed<ToServer>): Promise<void> {
		const { body } = message;
		if (body.type === "received") return this.#received(body.answerTo);
		return this.#alone(body.operationId, async () => {
			// The rules, the pause and the time are looked at when it is its turn, not before.
			if (body.type === "ask") {
				await this.#asked.run(() => this.#ask(message as Signed<Ask>, body));
			} else if (body.type === "approved") {
				await this.#approvals.run(() => this.#approved(body.operationId, body.approval));
			} else await this.#denied(body.operationId);
		});
	}

	/** Starts what the owner has approved with a command. Call it every second or so. */
	async checkLocalApprovals() {
		const { journal, localApproval, now } = this.#options;
		for (const { state, operationId, planHash } of journal.all()) {
			if (state !== "waiting" || !planHash) continue;
			if (!(await localApproval(operationId, planHash, now()))) continue;
			await this.#alone(operationId, async () => {
				const entry = journal.get(operationId);
				if (entry?.state === "waiting") await this.#start(entry, null, null);
			});
		}
	}

	#alone(operationId: string, work: () => Promise<void>): Promise<void> {
		const next = (this.#busy.get(operationId) ?? Promise.resolve()).then(work).catch((error) => {
			this.#options.log(`${operationId}: ${textOf(error)}`);
		});
		this.#busy.set(operationId, next);
		return next.finally(() => {
			if (this.#busy.get(operationId) === next) this.#busy.delete(operationId);
		});
	}

	async #received(answerId: string) {
		const { journal } = this.#options;
		for (const map of [this.#looks, this.#loose]) {
			for (const [id, answer] of map) if (answer.answerId === answerId) map.delete(id);
		}
		const found = journal.all().find((entry) => entry.answerId === answerId);
		if (!found) return;
		await this.#alone(found.operationId, async () => {
			const entry = journal.get(found.operationId);
			if (entry?.answerId !== answerId || entry.received) return;
			await journal.save(
				entry.state === "answered" ? trimmed(entry) : { ...entry, received: true },
			);
		});
	}

	async #ask(message: Signed<Ask>, ask: Ask) {
		const { journal, now, log } = this.#options;
		const { operationId, operation } = ask;
		const operationHash = await hashOf(operation as Json);
		const look = this.#looks.get(operationId);
		const known = journal.get(operationId);
		if (look || known) {
			// The service asks again when it has missed the answer.
			if ((look ?? known)?.operationHash !== operationHash) {
				log(`${operationId}: refused a second operation with the same id`);
			} else if (look) this.#options.onAnswer(look);
			else if (known) for (const answer of answered(known)) this.#options.onAnswer(answer);
			return;
		}

		const entry: Entry = {
			v: 1,
			operationId,
			ask: message,
			operation,
			operationHash,
			state: "waiting",
			plan: null,
			planHash: null,
			nonce: null,
			answer: null,
			answerId: null,
			received: false,
			updatedAt: now(),
		};
		let plan: Plan;
		let unasked: Unasked | undefined;
		try {
			const { decision, hash, original, settings } = await this.#judge(entry, null);
			if (decision.outcome === "never") return this.#refuse(entry, decision);
			const work = this.#work(settings, entry, null, null);
			const runner = this.#runner(original ?? operation);
			if (isLook(operation) && decision.outcome === "run") {
				const output = await within(runner.look(operation, work), this.#limits.look);
				return this.#finish(entry, { state: "done", output, undoable: false, plan: null });
			}
			const draft = isLook(operation)
				? lookDraft(operation)
				: await within(runner.plan(operation, work), this.#limits.look);
			// Now that the rows are counted, a rule may say something else.
			const again = await this.#judge(entry, draft.rows, true);
			unasked = again.unasked;
			plan = {
				v: 1,
				operationId,
				serverId: settings.serverId,
				operation,
				policyHash: again.hash,
				decision: again.decision,
				summary: draft.summary,
				preview: draft.preview,
				before: draft.before,
				after: draft.after,
				rows: draft.rows,
				undoable: draft.undoable,
				createdAt: now(),
			};
			if (again.hash !== hash) throw new Refusal("The rules changed just now. Ask again");
			if (again.decision.outcome === "never") return this.#refuse(entry, again.decision);
			if (!fits(plan)) throw new Refusal("The change is too large to show to a person");
		} catch (error) {
			return this.#stopped(entry, error);
		}
		const planHash = await hashOf(plan as unknown as Json);
		const planned: Entry = { ...entry, plan, planHash, unasked };
		if (plan.decision.outcome === "run") return this.#run(planned, null, null);
		await this.#answer(planned, "waiting", { state: "waiting", plan, planHash });
	}

	async #approved(operationId: string, approval: Signed<Approval>) {
		const entry = this.#options.journal.get(operationId);
		if (!entry) return this.#unknown(operationId);
		if (entry.state === "answered") return this.#again(entry);
		if (entry.state !== "waiting" || !entry.plan) return;
		const settings = await this.#options.settings();
		const checked = await checkApproval(approval, {
			settings,
			plan: entry.plan,
			now: this.#options.now(),
		});
		if (!checked.ok) return this.#refuse(entry, no(checked.reason));
		if (this.#options.journal.all().some(({ nonce }) => nonce === checked.nonce)) {
			return this.#refuse(entry, no("The approval was used before"));
		}
		await this.#start(entry, approval, checked.nonce);
	}

	async #denied(operationId: string) {
		const entry = this.#options.journal.get(operationId);
		if (!entry) return this.#unknown(operationId);
		if (entry.state === "answered") return this.#again(entry);
		if (entry.state === "waiting") await this.#refuse(entry, no("A person said no"));
	}

	/** Runs something a person approved, if the rules are still those it was planned under. */
	async #start(entry: Entry, approval: Signed<Approval> | null, nonce: string | null) {
		const { plan } = entry;
		if (!plan) return;
		try {
			const { decision, hash } = await this.#judge(entry, plan.rows);
			if (decision.outcome === "never") return await this.#refuse(entry, decision);
			if (hash !== plan.policyHash) throw new Refusal("The rules changed since. Ask again");
			if (decision.critical && approval) {
				throw new Refusal("By now this needs approval on the server itself. Ask again");
			}
		} catch (error) {
			return this.#stopped(entry, error);
		}
		await this.#run(entry, approval, nonce);
	}

	/** The one place that changes anything. What is on disk says so first. */
	async #run(entry: Entry, approval: Signed<Approval> | null, nonce: string | null) {
		const { journal, now, settings } = this.#options;
		const { operation, plan } = entry;
		if (!plan) return;
		let runner: Runner<Work>;
		let work: Work;
		const started: Entry = { ...entry, state: "started", nonce, updatedAt: now() };
		try {
			runner = this.#runner(this.#original(operation) ?? operation);
			work = this.#work(await settings(), entry, approval, plan);
			await journal.save(started);
		} catch (error) {
			return this.#stopped(entry, error);
		}
		try {
			if (isLook(operation)) {
				const output = await within(runner.look(operation, work), this.#limits.look);
				return await this.#finish(started, { state: "done", output, undoable: false, plan });
			}
			// The signal comes first. Only what doesn't listen to it is given up on, twice as late.
			await within(runner.run(operation, plan, work), this.#limits.change * 2);
		} catch (error) {
			if (error instanceof TooSlow && !isLook(operation)) {
				return this.#finish(started, {
					state: "failed",
					message: "It took too long, and may still have happened. Look before trying again",
				});
			}
			return this.#stopped(started, error);
		}
		await this.#finish(started, {
			state: "done",
			output: { type: "nothing" },
			undoable: plan.undoable,
			plan,
		});
	}

	get #limits() {
		return this.#options.limits ?? { look: 30_000, change: 60_000 };
	}

	#runner(operation: Operation): Runner<Work> {
		const { helper, local } = this.#options;
		if (!KINDS[operation.kind].helper) return local;
		if (!helper) throw new Refusal("The helper that does this isn't running on the server");
		return helper;
	}

	#work(settings: Settings, entry: Entry, approval: Signed<Approval> | null, plan: Plan | null) {
		if (!entry.ask) throw new Refusal("This operation is over");
		const { look, change } = this.#limits;
		return {
			operationId: entry.operationId,
			settings,
			restorePoints: this.#options.restorePoints,
			signal: AbortSignal.timeout(plan && !isLook(entry.operation) ? change : look),
			ask: entry.ask,
			approval,
			plan,
		};
	}

	/** The change that an undo takes back. */
	#original(operation: Operation): Operation | null {
		if (operation.kind !== "undo") return null;
		const entry = this.#options.journal.get(operation.operationId);
		if (entry?.answer?.state !== "done" || !entry.answer.undoable) {
			throw new Refusal("This server has nothing to undo for that operation");
		}
		return entry.operation;
	}

	/** Rows of this table that changed in the last hour with nobody asked. */
	#rowsLately(table: string, now: number) {
		let rows = 0;
		for (const [id, unasked] of this.#unasked) {
			if (unasked.at <= now - UNASKED_TIME) this.#unasked.delete(id);
			else if (unasked.table === table) rows += unasked.rows;
		}
		return rows;
	}

	/** `claim`: if a rule lets it run, its rows count from now on for the next one. */
	async #judge(entry: Entry, rows: number | null, claim = false) {
		const { operation, ask } = entry;
		if (!ask) throw new Refusal("This operation is over");
		if (await this.#options.paused()) throw new Refusal("The server's owner has paused it");
		const [{ policy, problem }, settings] = await Promise.all([
			this.#options.policy(),
			this.#options.settings(),
		]);
		if (problem) throw new Refusal("The server's own rules can't be read, so nothing is allowed");
		const original = this.#original(operation);
		const hash = await policyHash(policy, ask.body.policy);
		// No `await` from here to the end, or two changes at once could both take the last rows.
		const now = this.#options.now();
		const table = tableOf(operation);
		const rowsLately = table === null ? 0 : this.#rowsLately(table, now);
		const facts = { now, rows, rowsLately };
		const decision = judge(policy, ask.body.policy, operation, original, facts);
		let unasked: Unasked | undefined;
		if (claim && decision.outcome === "run" && table !== null && rows) {
			unasked = { table, rows, at: now };
			this.#unasked.set(entry.operationId, unasked);
		}
		return { settings, original, decision, hash, unasked };
	}

	/** A refusal means that nothing happened. Anything else may have gone wrong halfway. */
	#stopped(entry: Entry, error: unknown) {
		return error instanceof Refusal
			? this.#refuse(entry, no(error.message))
			: this.#finish(entry, { state: "failed", message: textOf(error) });
	}

	#refuse(entry: Entry, decision: Decision) {
		return this.#finish(entry, { state: "refused", decision });
	}

	#finish(entry: Entry, answer: Answer) {
		const sendable = fits(answer);
		const result: Answer = sendable
			? answer
			: {
					state: "failed",
					message: "What came back is too large, or isn't text, so it can't be sent",
				};
		// A change that is done stays done, whatever is wrong with telling it.
		if (!sendable && answer.state === "done" && !isLook(entry.operation)) {
			return this.#answer(entry, "answered", { ...answer, plan: null });
		}
		return this.#answer(entry, "answered", result);
	}

	/** Writes the answer down, then lets it be sent. */
	async #answer(entry: Entry, state: Entry["state"], answer: Answer) {
		const { journal, now, onAnswer, log } = this.#options;
		const answerId = crypto.randomUUID();
		const next: Entry = { ...entry, state, answer, answerId, received: false, updatedAt: now() };
		if (answer.state === "refused") {
			this.#unasked.delete(entry.operationId);
			delete next.unasked;
		}
		const simple = { operationId: entry.operationId, answerId, answer };
		// Nothing changed and nobody was asked, so there is nothing to remember.
		if (isLook(entry.operation) && !entry.plan) {
			this.#looks.set(entry.operationId, { ...simple, operationHash: entry.operationHash });
			return onAnswer(simple);
		}
		try {
			await journal.save(next, isLook(entry.operation) ? withoutOutput(next) : next);
		} catch (error) {
			// A full disk must not hide what happened. After a restart it would be reported as unknown.
			log(`${entry.operationId}: can't write the journal: ${textOf(error)}`);
			if (state === "waiting") {
				const decision = no("The server can't write to its disk, so nothing was started");
				this.#loose.set(entry.operationId, { ...simple, answer: { state: "refused", decision } });
				return onAnswer({ ...simple, answer: { state: "refused", decision } });
			}
			journal.remember(next);
		}
		onAnswer(simple);
	}

	async #again(entry: Entry) {
		for (const answer of answered(entry)) this.#options.onAnswer(answer);
	}

	#unknown(operationId: string) {
		const decision = no("The server no longer knows this operation. Ask again");
		const answer: Answered = this.#loose.get(operationId) ?? {
			operationId,
			answerId: crypto.randomUUID(),
			answer: { state: "refused", decision },
		};
		this.#loose.set(operationId, answer);
		this.#options.onAnswer(answer);
	}
}

const answered = ({ operationId, answerId, answer }: Entry): Answered[] =>
	answerId && answer ? [{ operationId, answerId, answer }] : [];

/** Whether it can be signed and sent at all. */
function fits(value: Plan | Answer) {
	try {
		return Buffer.byteLength(canonical(value as unknown as Json)) <= MAX_ANSWER;
	} catch {
		return false;
	}
}

const lookDraft = (operation: Operation): Draft => ({
	summary: `${KINDS[operation.kind].label}. Nothing changes`,
	preview: { type: "look" },
	before: null,
	after: null,
	rows: null,
	undoable: false,
});

/** What a look found isn't kept on disk. */
const withoutOutput = (entry: Entry): Entry =>
	entry.answer?.state === "done"
		? {
				...entry,
				answer: { state: "failed", message: "The result was lost in a restart. Ask again" },
			}
		: entry;

const withoutContent = (operation: Operation): Operation => {
	if (operation.kind === "file.write") return { ...operation, content: "" };
	if (operation.kind !== "file.edit") return operation;
	return { ...operation, find: "[removed]", replace: "[removed]" };
};

/** What is left once the service has the answer: enough to recognize a repeat and to judge an undo. */
const trimmed = (entry: Entry): Entry => ({
	...entry,
	ask: null,
	operation: withoutContent(entry.operation),
	plan: null,
	answer:
		entry.answer?.state === "done"
			? { ...entry.answer, output: { type: "nothing" }, plan: null }
			: entry.answer,
	received: true,
});
