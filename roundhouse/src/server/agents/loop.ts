// The hub's own agent: a model, its tools and a history that only grows, until the task is done or needs a person.
import { setTimeout as wait } from "node:timers/promises";
import { type Crosstie, open } from "crosstie";
import type { Message, Part, RunEvent, RunRequest } from "../../shared/llm.ts";
import type { Model } from "../../shared/model.ts";
import type { Assignment, Ended, Worker } from "../board/worker.ts";
import { dispatch } from "../dispatch.ts";
import type { Hub } from "../hub.ts";
import { models, providers } from "../providers/models.ts";
import { modeFor } from "../quota/mode.ts";
import { token } from "../secrets.ts";
import { brief, rules } from "./brief.ts";
import { type Desk, type Result, type ToolCall, tools, use } from "./tools.ts";

/** What one run may use before a person has to say go on. In settings as "agents". Null: no limit. */
type Limits = { steps: number; minutes: number; tokens: number | null; dollars: number | null };
const usual: Limits = { steps: 150, minutes: 60, tokens: 3_000_000, dollars: 5 };

/** Past this a longer history costs more than reading the files again. */
const longest = 160_000;
const perToken = 3.5;

type Done = Extract<RunEvent, { type: "done" }>;
type Failed = Extract<RunEvent, { type: "error" }>;

export const hubWorker: Worker = {
	name: "hub",
	missing(hub, project) {
		const mode = modeFor(hub, { who: { type: "task", id: "", project: project.id } });
		const able = usable(hub).filter((model) => mode !== "local" || model.local);
		if (project.model !== "auto" && !able.some((model) => model.id === project.model))
			return `${project.model} is turned off, has no key, can't call tools, or isn't on this machine while the mode is Local only. Choose another model for this project.`;
		if (able.length) return null;
		if (mode === "local" && usable(hub).length)
			return "The mode is Local only, and no model on this machine can use tools. Add one on the Models page, or change the mode.";
		// Many local servers don't say what their models can do.
		const mute = ready(hub);
		return mute.length
			? `An agent needs a model that can use tools, and ${mute.length === 1 ? `${mute[0]!.label} isn't` : `none of your ${mute.length} models is`} marked as one. If one can, say so under Edit on the Models page. If not, add another.`
			: "There is no model to work with. Add one on the Models page.";
	},
	start(hub, run) {
		const stopped = new AbortController();
		const signal = AbortSignal.any([run.signal, stopped.signal, hub.closing]);
		const inbox: Mail[] = [];
		const done = work(hub, run, inbox, signal).catch(
			(error: unknown): Ended =>
				signal.aborted
					? { result: "stopped" }
					: { result: "failed", why: error instanceof Error ? error.message : String(error) },
		);
		return {
			done,
			async stop() {
				stopped.abort();
				await done;
			},
			message: (from, text) => inbox.push({ from, text }),
		};
	},
};
type Mail = { from: string; text: string };

/** Models that could be asked now. */
function ready(hub: Hub): Model[] {
	const open = new Set(
		providers(hub)
			.filter((one) => one.enabled && (one.hasKey || !one.needsKey))
			.map((one) => one.id),
	);
	return models(hub).filter((model) => model.enabled && open.has(model.provider));
}
const usable = (hub: Hub) => ready(hub).filter((model) => model.tools);

const said = (text: string): Message => ({ role: "user", content: [{ type: "text", text }] });
const textOf = (message: Message) =>
	message.content
		.map((part) => (part.type === "text" ? part.text : ""))
		.join("")
		.trim();
const callsIn = (message: Message | undefined) =>
	(message?.content ?? []).filter(
		(part): part is Extract<Part, { type: "tool_call" }> => part.type === "tool_call",
	);

/** The history of one session, in memory and in the database, always the same. */
class History {
	readonly messages: Message[] = [];
	#hub: Hub;
	#task: number;
	id: string;
	constructor(hub: Hub, task: number, id: string | null) {
		this.#hub = hub;
		this.#task = task;
		this.id = id ?? token();
		if (id)
			for (const row of hub.db.all<{ body: string }>(
				"SELECT body FROM agent_history WHERE session = ? AND task = ? ORDER BY id",
				id,
				task,
			))
				this.messages.push(JSON.parse(row.body) as Message);
	}
	add(...messages: Message[]) {
		this.#hub.db.tx(() => {
			for (const message of messages)
				this.#hub.db.run(
					"INSERT INTO agent_history (session, task, body) VALUES (?, ?, ?)",
					this.id,
					this.#task,
					JSON.stringify(message),
				);
		});
		this.messages.push(...messages);
	}
	/** A new session with only this in it. The old one goes: what mattered is in the files and in memory. */
	restart(first: Message) {
		this.id = token();
		this.messages.length = 0;
		this.#hub.db.tx(() => {
			this.#hub.db.run("DELETE FROM agent_history WHERE task = ?", this.#task);
			this.add(first);
		});
	}
	/** About how many tokens it is, for when no model has counted it yet. */
	size() {
		return Math.ceil((JSON.stringify(this.messages).length + rules.length + 6000) / perToken);
	}
}

async function openMemory(run: Assignment): Promise<Crosstie | null> {
	try {
		return await open(run.worktree);
	} catch (error) {
		run.emit({
			type: "note",
			text: `Works without this project's memory: ${error instanceof Error ? error.message : error}`,
		});
		return null;
	}
}

async function work(hub: Hub, run: Assignment, inbox: Mail[], signal: AbortSignal): Promise<Ended> {
	const memory = await openMemory(run);
	// A model that thinks for ten minutes, or a person who takes an hour to answer, is not a dead run.
	const alive = setInterval(run.beat, 60_000);
	try {
		return await turns(hub, run, inbox, signal, memory);
	} finally {
		clearInterval(alive);
		memory?.close();
	}
}

async function turns(
	hub: Hub,
	run: Assignment,
	inbox: Mail[],
	signal: AbortSignal,
	memory: Crosstie | null,
): Promise<Ended> {
	const limits = { ...usual, ...hub.db.setting<Partial<Limits>>("agents", {}) };
	const spent = { steps: 0, tokens: 0, dollars: 0 };
	const began = performance.now();
	const floor = tierNeeded(hub, run);
	const avoid: string[] = [];
	if (floor)
		run.emit({ type: "note", text: `Sent back ${run.returned} times, so a more capable model takes over.` });

	let model: Model | undefined = models(hub).find((one) => one.id === run.model);
	// Unknown until the router has chosen. The smallest that could be chosen is the safe guess.
	const room = () =>
		model?.context ??
		Math.min(longest, ...usable(hub).flatMap((one) => (one.tier < floor ? [] : [one.context])));
	/** While the router hasn't chosen, the smallest that could be is the safe guess here too. */
	const plain = () =>
		(model?.tier ?? Math.min(...usable(hub).flatMap((one) => (one.tier < floor ? [] : [one.tier])))) < 2;
	const desk: Desk = {
		hub,
		run,
		signal,
		memory,
		by: () => ({
			agent: run.agent,
			model: model?.id,
			run: run.id,
			task: String(run.task.number),
			trust: "agent",
		}),
		cap: 0,
		outputs: [],
		seen: new Set(),
		warned: new Set(),
		plain,
		changes: 0,
		checkedAt: -1,
		refusedAt: -1,
		waited: 0,
		say: (to, text) => say(run, to, text),
		unread: () => inbox.length > 0,
	};
	/** Characters: an eighth of the context for one answer, and half of it for the brief. */
	const fit = () => {
		desk.cap = Math.round(Math.min(30_000, Math.max(1500, (room() * perToken) / 8)));
		return Math.min(120_000, room() * perToken * 0.5);
	};

	// A better model starts from the task and the work, not from the thoughts of the one that failed.
	const history = new History(hub, run.task.id, floor ? null : run.session);
	const begin = async (handover?: string) => {
		history.restart(said(await brief(hub, run, memory, fit(), plain(), handover)));
		run.emit({ type: "session", id: history.id });
	};
	fit();
	if (!history.messages.length) await begin();
	else {
		run.emit({ type: "note", text: "Continues where it stopped." });
		mend(history);
		const news = run.feedback
			? `Before you go on:\n\n${run.feedback}\n\nDeal with this, run the checks, then finish.`
			: "You were interrupted, and can go on now. Look at the files again before you rely on what you did last.";
		history.add(said(news));
		run.emit({ type: "session", id: history.id });
	}

	let used = history.size();
	let clearing = false;
	let silent = 0;
	let tries = 0;
	let refusals = 0;
	const repeats = new Repeats();

	for (;;) {
		if (signal.aborted) return { result: "stopped" };
		const minutes = (performance.now() - began - desk.waited) / 60_000;
		const over =
			spent.steps >= limits.steps
				? `${limits.steps} steps`
				: minutes >= limits.minutes
					? `${limits.minutes} minutes`
					: spent.tokens >= (limits.tokens ?? Infinity)
						? `${limits.tokens!.toLocaleString("en")} tokens`
						: spent.dollars >= (limits.dollars ?? Infinity)
							? `$${limits.dollars}`
							: null;
		if (over)
			return {
				result: "stuck",
				why: `It used the ${over} one run may use and isn't done. Its work is kept. Resume to give it as much again.`,
			};

		for (const mail of inbox.splice(0)) {
			// The board has put it in the transcript.
			history.add(said(`Message from ${mail.from === "person" ? "the person" : mail.from}:\n${mail.text}`));
		}
		if (memory && spent.steps > 0 && spent.steps % 5 === 0) {
			const news = await memory.since(run.id).catch(() => null);
			if (news?.changes.length)
				history.add(said(`What the project knows has changed since you last looked:\n${news.text}`));
		}

		const limit = Math.min(room(), longest);
		if (!clearing && used > limit * 0.7 && history.messages.length > 2) {
			clearing = true;
			history.add(
				said(
					"Your history is nearly full and will be cleared after your next answer. The files stay as they are. Save with note what others should know. Then write in a few lines what you were doing, what you found out, and what is left. Call no other tools.",
				),
			);
		}

		const answer = await ask(
			hub,
			run,
			history.messages,
			{ avoid, floor, maxOutput: Math.min(32_000, Math.floor(room() / 4)) },
			signal,
		);
		spent.steps++;
		if (answer.type === "error") {
			if (signal.aborted || answer.code === "stopped") return { result: "stopped" };
			if (answer.code === "too_long" && history.messages.length > 1) {
				run.emit({
					type: "note",
					text: "The history got too long for the model. Starts a fresh one from the work so far.",
				});
				await begin();
				used = history.size();
				clearing = false;
				if (++tries > 3) return { result: "failed", why: answer.message };
				continue;
			}
			const end = await afterError(answer, ++tries, run, signal);
			if (end) return end;
			continue;
		}
		tries = 0;
		model = models(hub).find((one) => one.id === answer.model) ?? model;
		fit();
		const total = answer.usage.input + answer.usage.cacheRead + answer.usage.cacheWrite + answer.usage.output;
		used = Math.max(total, 1);
		spent.tokens += total;
		spent.dollars += answer.cost;
		run.emit({ type: "usage", tokens: total, cost: answer.cost, unpriced: answer.unpriced });

		const words = textOf(answer.message);
		for (const part of answer.message.content)
			if (part.type === "thinking" && part.text.trim()) run.emit({ type: "thinking", text: part.text });
		if (words) run.emit({ type: "said", text: words });

		if (answer.stop === "refusal") {
			if (++refusals > 1 || run.model !== "auto")
				return {
					result: "stuck",
					why: `The model declined to work on this.${words ? ` It said: ${words}` : ""}`,
				};
			avoid.push(answer.model);
			continue;
		}
		history.add(answer.message);
		const calls = callsIn(answer.message);

		if (calls.length) {
			silent = 0;
			// Cut off in the middle, a call may look whole and not be.
			const results: Result[] =
				answer.stop === "length"
					? calls.map(() => ({
							text: "Not run: your answer was cut off. Send this call again, with less in it.",
							ok: false,
						}))
					: await use(desk, calls, (index) => `${spent.steps}.${index + 1}`);
			// What a stopped command did is unknown. mend() says so when the run goes on.
			if (signal.aborted) return { result: "stopped" };
			history.add({
				role: "tool",
				content: calls.map((call, index) => ({
					type: "tool_result",
					callId: call.id,
					content: `${results[index]?.text ?? "Not run."}${results[index] ? repeats.warning(call, results[index]) : ""}`,
					...(results[index]?.ok === false && { isError: true }),
				})),
			});
			used += Math.ceil(results.reduce((sum, result) => sum + result.text.length, 0) / perToken);
			const end = results.find((result) => result.ends)?.ends;
			if (end) return end;
			if (repeats.hopeless)
				return {
					result: "stuck",
					why: `It kept repeating the same step without getting further: ${repeats.hopeless}`,
				};
		}
		if (clearing) {
			clearing = false;
			run.emit({
				type: "note",
				text: "Its context was full. Starts a fresh one from the task and the work so far.",
			});
			await begin(words.slice(0, 4000));
			used = history.size();
			repeats.reset();
			// The brief alone nearly fills this model: it would clear itself again and again.
			if (used > limit * 0.7)
				return {
					result: "stuck",
					why: `This task needs more context than ${model?.label ?? "the model"} has. Choose a larger model.`,
				};
			continue;
		}
		if (calls.length) continue;

		if (answer.stop === "length")
			history.add(said("Your answer was cut off because it was too long. Go on in smaller steps."));
		else if (++silent < 3)
			history.add(
				said(
					"You called no tool, so nothing happened. If the task is done and checked, call finish. If not, call the next tool.",
				),
			);
		else
			return {
				result: "stuck",
				why: `It stopped using its tools. Its last words: ${words.slice(0, 1000) || "none"}`,
			};
	}
}

/** One model call. Passes on what it says as it comes. */
async function ask(
	hub: Hub,
	run: Assignment,
	history: Message[],
	/** `maxOutput` keeps a small model that thinks in circles from never answering. */
	how: Pick<RunRequest, "avoid" | "floor" | "maxOutput">,
	signal: AbortSignal,
): Promise<Done | Failed> {
	const events = dispatch(hub, {
		model: run.model,
		...how,
		messages: [{ role: "system", content: [{ type: "text", text: rules }] }, ...history],
		tools,
		kind: "agent",
		thread: run.id,
		who: { type: "task", id: String(run.task.id), project: run.project.id },
		signal,
	});
	let last: string | undefined = shownModel.get(run);
	const show = (model: string, why?: string) => {
		if (model !== last) run.emit({ type: "model", model, why });
		last = model;
		shownModel.set(run, model);
	};
	for await (const event of events) {
		if (event.type === "routed") show(event.decision.chosen, event.decision.why);
		else if (event.type === "switched") show(event.to, event.why);
		else if (event.type === "waiting") run.emit({ type: "note", text: event.why });
		else if (event.type === "text") run.emit({ type: "delta", of: "said", text: event.text });
		else if (event.type === "thinking") run.emit({ type: "delta", of: "thinking", text: event.text });
		else if (event.type === "done" || event.type === "error") return event;
	}
	return { type: "error", code: "unknown", message: "The model's answer ended without a result." };
}
const shownModel = new WeakMap<Assignment, string>();

/** Waits when that may help, or says how the run ends. */
async function afterError(
	error: Failed,
	tries: number,
	run: Assignment,
	signal: AbortSignal,
): Promise<Ended | null> {
	const { code, message, retryAt } = error;
	if (code === "no_model" || code === "auth") return { result: "stuck", why: message };
	if (code === "bad_request") return { result: "failed", why: message };
	const until = retryAt ? Date.parse(retryAt) - Date.now() : null;
	if (code === "quota" || (until !== null && until > 120_000))
		return { result: "failed", why: message, retryAt };
	if (tries > 4) return { result: "failed", why: message };
	const ms = Math.max(until ?? 0, 2000 * 3 ** (tries - 1));
	run.emit({ type: "note", text: `${message} Tries again in ${Math.ceil(ms / 1000)} seconds.` });
	await wait(ms, undefined, { signal }).catch(() => {});
	return null;
}

/** The tier that should do after work came back twice: one above the last model's. 0 when any will do, or nothing is better. */
function tierNeeded(hub: Hub, run: Assignment): number {
	if (run.returned < 2 || run.model !== "auto") return 0;
	const last = hub.db.get<{ model: string }>(
		"SELECT model FROM runs WHERE task = ? AND id <> ? AND model IS NOT NULL ORDER BY started_at DESC LIMIT 1",
		run.task.id,
		run.id,
	)?.model;
	const all = usable(hub);
	const tier = all.find((model) => model.id === last)?.tier;
	return tier !== undefined && all.some((model) => model.tier > tier) ? tier + 1 : 0;
}

/** A run that was cut off may have asked for tools and never heard back. Every call needs an answer before the next message. */
function mend(history: History) {
	const calls = callsIn(history.messages.at(-1));
	if (calls.length)
		history.add({
			role: "tool",
			content: calls.map((call: ToolCall) => ({
				type: "tool_result",
				callId: call.id,
				content: "Interrupted. It may have run in part: look before you do it again.",
				isError: true,
			})),
		});
}

function say(run: Assignment, to: string | null, text: string): string {
	const receiver = to?.trim().replace(/^agent (?=\d+$)/i, "Agent ") || null;
	const heard = run.say?.(receiver, text) ?? [];
	if (heard.length) return `Sent to ${heard.join(", ")}.`;
	return receiver ? `${receiver} isn't working now, so nobody read it.` : "Nobody else is working now.";
}

/** Notices the same call with the same answer again and again, which small models fall into. */
class Repeats {
	#seen = new Map<string, number>();
	hopeless: string | null = null;
	warning(call: ToolCall, { text, ok }: Result): string {
		const key = JSON.stringify([call.name, call.args, text]);
		const times = (this.#seen.get(key) ?? 0) + 1;
		this.#seen.set(key, times);
		if (times >= 6) this.hopeless = `${call.name} ${JSON.stringify(call.args)}`.slice(0, 300);
		if (!ok && times === 2)
			return "\n\nYou sent exactly this before and got the same answer. Sending it again won't help: change it.";
		return times >= 3
			? `\n\nThis is the same call with the same answer for the ${times}th time. Try something else.`
			: "";
	}
	reset() {
		this.#seen.clear();
	}
}
