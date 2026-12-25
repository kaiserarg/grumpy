// Codex as a worker: the person's own `codex`, with their sign-in and their plan.
// https://learn.chatgpt.com/docs/non-interactive-mode, and exec_events.rs in github.com/openai/codex
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import type { LogChoice } from "../../shared/logs.ts";
import { costOf } from "../../shared/price.ts";
import type { Assignment, Ended, Worker } from "../board/worker.ts";
import type { Hub } from "../hub.ts";
import { catalog, matcher } from "../providers/catalog.ts";
import { readLogs } from "../quota/logs.ts";
import { quotaOfSource } from "../quota/quotas.ts";
import {
	assignment,
	atLeast,
	ending,
	find,
	inside,
	launch,
	limited,
	memoryServer,
	number,
	oneLine,
	output,
	record,
	signedOut,
	string,
	versionOf,
} from "./program.ts";

const nothingKnown = { input: null, output: null, cacheRead: null, cacheWrite: null };
const LEAST = "0.50.0";

export async function missing(): Promise<string | null> {
	const path = find("codex");
	if (!path) return "Codex isn't installed, or `codex` is not on the hub's PATH.";
	const version = await versionOf(path);
	if (!version) return "`codex --version` fails. Run it in a terminal to see why.";
	if (!atLeast(version, LEAST)) return `Codex ${version} is too old. Update it to ${LEAST} or newer.`;
	return null;
}

export const codex: Worker = {
	name: "codex",
	// A used-up limit on the plan counts as missing, so the board waits for the reset and says so.
	missing: async (hub) => (await missing()) ?? quotaOfSource(hub, "codex").out,
	start(hub, run) {
		const stop = new AbortController();
		const inbox: string[] = [];
		const done = work(hub, { ...run, signal: AbortSignal.any([run.signal, stop.signal]) }, inbox);
		return {
			done,
			async stop() {
				stop.abort();
				await done.catch(() => {});
			},
			message(from, text) {
				run.emit({ type: "message", from, text });
				inbox.push(from === "person" ? text : `Message from ${from}, for your information:\n\n${text}`);
			},
		};
	},
};

const toml = (value: string | string[] | Record<string, string>): string => {
	if (typeof value === "string") return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(toml).join(", ")}]`;
	return `{ ${Object.entries(value)
		.map(([key, text]) => `${key} = ${toml(text)}`)
		.join(", ")} }`;
};

/** The prompt comes on stdin ("-"). Codex keeps its commands inside the worktree with its own sandbox. */
export function codexArgs(run: Assignment, session: string | null): string[] {
	const { command, args, env } = memoryServer(run, `${run.agent} (Codex)`);
	const settings: [string, string][] = [
		// Nobody is there to ask, so what its sandbox doesn't allow fails.
		["approval_policy", toml("never")],
		// The person may trust this project, and that covers its worktrees. But an agent can write a .codex folder
		// here, with commands to run. A decision about this very folder comes before theirs.
		[
			"projects",
			`{ ${[...new Set([run.worktree, realpathSync(run.worktree)])].map((path) => `${toml(path)} = { trust_level = "untrusted" }`).join(", ")} }`,
		],
		["sandbox_workspace_write.network_access", String(run.project.network)],
		["mcp_servers.crosstie.command", toml(command)],
		["mcp_servers.crosstie.args", toml(args)],
		["mcp_servers.crosstie.env", toml(env)],
		["mcp_servers.crosstie.default_tools_approval_mode", toml("approve")],
	];
	const [provider, ...name] = run.model.split("/");
	const model = name.length
		? provider === "openai"
			? name.join("/")
			: ""
		: run.model === "auto"
			? ""
			: run.model;
	return [
		"exec",
		"--json",
		"--sandbox",
		"workspace-write",
		"--cd",
		run.worktree,
		...settings.flatMap(([key, value]) => ["-c", `${key}=${value}`]),
		...(model ? ["--model", model] : []),
		...(session ? ["resume", session] : []),
		"-",
	];
}

async function work(hub: Hub, run: Assignment, inbox: string[]): Promise<Ended> {
	const path = find("codex");
	if (!path) return { result: "stuck", why: "Codex isn't installed any more." };
	if (run.model.includes("/") && !run.model.startsWith("openai/"))
		run.emit({ type: "note", text: `Codex can't run ${run.model}, so it uses its own default model.` });
	else if (run.model !== "auto") run.emit({ type: "model", model: run.model });
	let prompt = await assignment(hub, run);
	let { session } = run;
	const counted = usedBefore(hub, run);
	for (;;) {
		const since = hub.now().toISOString();
		const reader = new Reader(hub, run);
		const program = launch(run, path, codexArgs(run, session), (event) => reader.take(event));
		program.write(prompt);
		program.end();
		const { code, stderr, ended } = await program.done;
		await reader.settled();
		if (reader.used) await count(hub, run, reader, counted, since);
		if (ended === "stopped") return { result: "stopped" };
		if (ended === "silent")
			return { result: "failed", why: "Codex said nothing for 30 minutes, so it was stopped." };
		if (!reader.finished) {
			const why = reader.trouble || stderr.split("\n").at(-1) || `Codex ended with code ${code}.`;
			// A session can be gone: cleaned up, or from another machine. The files are still there.
			if (
				session &&
				!reader.session &&
				/no (saved |rollout|recorded )?.*(session|rollout|conversation|thread)|not found/i.test(
					`${why}\n${stderr}`,
				)
			) {
				run.emit({
					type: "note",
					text: "The earlier session is gone, so it starts over with the files as they are.",
				});
				session = null;
				prompt = await assignment(hub, { ...run, session: null });
				continue;
			}
			if (signedOut(why))
				return {
					result: "stuck",
					why: "Codex isn't signed in. Run `codex login` in a terminal and try again.",
				};
			const retryAt = limited(why) ? resetIn(why, hub.now()) : undefined;
			return { result: "failed", why: oneLine(why), ...(retryAt && { retryAt }) };
		}
		session = reader.session || session;
		// It can't be spoken to while it works, so it hears what came in now, in the same session.
		if (!inbox.length || !session) return ending(reader.last);
		prompt = inbox.splice(0).join("\n\n");
	}
}

/** What earlier runs of this session used. */
const usedBefore = (hub: Hub, run: Assignment) =>
	(run.session &&
		hub.db.get<{ tokens: number; cost: number }>(
			"SELECT total(tokens) AS tokens, total(cost) AS cost FROM runs WHERE session = ? AND id <> ?",
			run.session,
			run.id,
		)) || { tokens: 0, cost: 0 };

/**
 * Says what a turn used. Its log is the better source, when the person lets the hub read it: it has the model, also
 * when Codex chose that by itself, and each request apart, and long prompts cost more.
 */
async function count(
	hub: Hub,
	run: Assignment,
	{ session, used }: Reader,
	counted: { tokens: number; cost: number },
	since: string,
) {
	if (hub.db.setting<LogChoice>("logs", {}).codex) await readLogs(hub);
	const logged = hub.db.all<{ model: string; tokens: number; cost: number; unpriced: number }>(
		`SELECT model, sum(input + cache_write + output) AS tokens, sum(cost) AS cost, max(unpriced) AS unpriced
		FROM ledger WHERE source = 'codex' AND who_id = ? AND at >= ? GROUP BY model ORDER BY tokens DESC`,
		session,
		since,
	);
	if (logged[0]) {
		if (run.model !== logged[0].model) run.emit({ type: "model", model: logged[0].model });
		for (const { tokens, cost, unpriced } of logged)
			run.emit({ type: "usage", tokens, cost, unpriced: !!unpriced });
	}
	// A session that goes on counts from its start, so what was counted already is taken off.
	const { tokens, cost, unpriced } = used!;
	const carried = tokens >= counted.tokens ? counted : { tokens: 0, cost: 0 };
	const more = { tokens: tokens - carried.tokens, cost: Math.max(0, cost - carried.cost) };
	Object.assign(counted, { tokens, cost });
	if (!logged[0] && more.tokens) run.emit({ type: "usage", ...more, unpriced });
}

/** "Try again in 2 hours 5 minutes." */
export function resetIn(text: string, now: Date): string | undefined {
	const units = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };
	const said = /(?:try again|resets?) in ((?:\d+\s*(?:d|h|m|s)[a-z]*[\s,and]*)+)/i.exec(text)?.[1];
	if (!said) return undefined;
	let wait = 0;
	for (const [, count, unit] of said.matchAll(/(\d+)\s*([dhms])/gi))
		wait += Number(count) * units[unit!.toLowerCase() as "d"];
	return new Date(now.getTime() + wait).toISOString();
}

export class Reader {
	session = "";
	last = "";
	trouble = "";
	finished = false;
	/** Of the whole session so far. */
	used: { tokens: number; cost: number; unpriced: boolean } | null = null;
	#hub: Hub;
	#run: Assignment;
	#open = new Set<string>();
	#diffs: Promise<void> = Promise.resolve();

	constructor(hub: Hub, run: Assignment) {
		this.#hub = hub;
		this.#run = run;
	}
	settled() {
		return this.#diffs;
	}

	take(event: Record<string, unknown>) {
		switch (event.type) {
			case "thread.started":
				this.session = string(event.thread_id);
				if (this.session) this.#run.emit({ type: "session", id: this.session });
				break;
			case "item.started":
				this.#item(record(event.item), false);
				break;
			case "item.completed":
				this.#item(record(event.item), true);
				break;
			case "turn.completed":
				this.finished = true;
				this.#use(record(event.usage));
				break;
			case "turn.failed":
				this.finished = false;
				this.trouble = string(record(event.error).message);
				break;
			case "error":
				// Also sent when it only connects again, so by itself it isn't the end.
				this.trouble = string(event.message);
				break;
		}
	}

	#item(item: Record<string, unknown>, done: boolean) {
		const id = string(item.id);
		const { emit } = this.#run;
		const open = (kind: "command" | "edit" | "memory" | "other", title: string, input?: unknown) => {
			if (this.#open.has(id)) return;
			this.#open.add(id);
			emit({ type: "tool", id, kind, title: oneLine(title), ...(input !== undefined && { input }) });
		};
		const close = (ok: boolean, text: string, code?: number) => {
			this.#open.delete(id);
			emit({ type: "tool_done", id, ok, output: output(text), ...(code !== undefined && { code }) });
		};
		switch (item.type) {
			case "agent_message":
				if (!done) break;
				this.last = string(item.text);
				if (this.last.trim()) emit({ type: "said", text: this.last });
				break;
			case "reasoning":
				if (done && string(item.text).trim()) emit({ type: "thinking", text: string(item.text) });
				break;
			case "command_execution": {
				open("command", string(item.command));
				if (!done) break;
				const code = typeof item.exit_code === "number" ? item.exit_code : undefined;
				const declined = item.status === "declined" ? "Not allowed by Codex's rules.\n" : "";
				close(item.status === "completed" && !code, declined + string(item.aggregated_output), code);
				break;
			}
			case "file_change": {
				if (!done) break;
				const paths = (Array.isArray(item.changes) ? item.changes : []).map((one) =>
					inside(this.#run, string(record(one).path)),
				);
				open("edit", `Edit ${paths.join(", ")}`);
				close(item.status === "completed", "");
				if (item.status === "completed")
					for (const path of paths) this.#diffs = this.#diffs.then(() => this.#diff(id, path));
				break;
			}
			case "mcp_tool_call": {
				const memory = item.server === "crosstie";
				open(memory ? "memory" : "other", `${string(item.server)} ${string(item.tool)}`, item.arguments);
				if (!done) break;
				const content = record(item.result).content;
				const text = (Array.isArray(content) ? content : [])
					.map((one) => string(record(one).text))
					.join("\n");
				close(item.status === "completed", string(record(item.error).message) || text);
				break;
			}
			case "web_search":
				open("other", `Search the web: ${string(item.query)}`);
				if (done) close(true, "");
				break;
			case "error":
				if (done && string(item.message)) emit({ type: "note", text: oneLine(string(item.message)) });
				break;
		}
	}
	/** Codex only says which file changed. This is how the file differs from where the task started. */
	async #diff(id: string, path: string) {
		const ask = (args: string[]) =>
			new Promise<string>((resolve) => {
				const flags = ["-c", "core.fsmonitor=false", "diff"].concat([
					"--no-ext-diff",
					"--no-textconv",
					"--no-color",
					"--ignore-submodules=all",
				]);
				const options = { cwd: this.#run.worktree, maxBuffer: 20_000_000, timeout: 20_000 };
				// It exits with 1 when files differ.
				execFile("git", [...flags, ...args], options, (_, stdout) => resolve(stdout));
			});
		const text =
			(await ask([this.#run.base, "--", path])) || (await ask(["--no-index", "--", "/dev/null", path]));
		const from = text.indexOf("\n@@ ");
		if (from >= 0) this.#run.emit({ type: "edit", id, path, diff: output(text.slice(from + 1)) });
	}
	#use(usage: Record<string, unknown>) {
		const cacheRead = number(usage.cached_input_tokens);
		const cacheWrite = number(usage.cache_write_input_tokens);
		const input = Math.max(0, number(usage.input_tokens) - cacheRead - cacheWrite);
		const used = { input, output: number(usage.output_tokens), cacheRead, cacheWrite };
		const model = this.#run.model.startsWith("openai/")
			? matcher(catalog(this.#hub).entries, "openai")(this.#run.model.slice(7))
			: undefined;
		const { cost, unpriced } = costOf({ price: model?.price ?? nothingKnown }, used);
		this.used = { tokens: input + cacheWrite + used.output, cost, unpriced };
	}
}
