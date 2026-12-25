// Claude Code as a worker: the person's own `claude`, with their sign-in, their plan and their rules.
// https://code.claude.com/docs/en/headless

import type { Step } from "../../shared/board.ts";
import type { Assignment, Ended, Worker } from "../board/worker.ts";
import type { Hub } from "../hub.ts";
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
	type Program,
	record,
	signedOut,
	string,
	versionOf,
} from "./program.ts";

const LEAST = "2.1.0";

export async function missing(): Promise<string | null> {
	const path = find("claude");
	if (!path) return "Claude Code isn't installed, or `claude` is not on the hub's PATH.";
	const version = await versionOf(path);
	if (!version) return "`claude --version` fails. Run it in a terminal to see why.";
	if (!atLeast(version, LEAST))
		return `Claude Code ${version} is too old. Run \`claude update\` for ${LEAST} or newer.`;
	return null;
}

export const claudeCode: Worker = {
	name: "claude-code",
	// A used-up limit on the plan counts as missing, so the board waits for the reset and says so.
	missing: async (hub) => (await missing()) ?? quotaOfSource(hub, "claude-code").out,
	start(hub, run) {
		const stop = new AbortController();
		const signal = AbortSignal.any([run.signal, stop.signal]);
		const messages: string[] = [];
		let send: ((text: string) => void) | undefined;
		const done = work(hub, { ...run, signal }, (to) => {
			send = to;
			for (const text of messages.splice(0)) to(text);
		});
		return {
			done,
			async stop() {
				stop.abort();
				await done.catch(() => {});
			},
			message(from, text) {
				run.emit({ type: "message", from, text });
				const words = from === "person" ? text : `Message from ${from}, for your information:\n\n${text}`;
				if (send) send(words);
				else messages.push(words);
			},
		};
	},
};

/** The arguments. Edits in the worktree are allowed, and the project's own checks. Everything else is up to the person's rules. */
export function claudeArgs(run: Assignment, version: string): string[] {
	const memory = {
		mcpServers: { crosstie: { type: "stdio", ...memoryServer(run, `${run.agent} (Claude Code)`) } },
	};
	// A person wrote these. One with a "*" would allow more than itself.
	const checks = run.project.checks
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line && !line.startsWith("#") && !/[*()]/.test(line));
	const args = [
		"-p",
		"--input-format",
		"stream-json",
		"--output-format",
		"stream-json",
		"--verbose",
		"--include-partial-messages",
		"--permission-mode",
		"acceptEdits",
		// With -p nobody is asked whether to trust the folder: hooks in .claude/settings.json and servers in .mcp.json
		// would just run, outside any sandbox. A repository or an earlier agent may have written those.
		"--setting-sources",
		"user",
		"--mcp-config",
		JSON.stringify(memory),
		"--allowedTools",
		...["mcp__crosstie", ...checks.map((line) => `Bash(${line})`)],
		"--disallowedTools",
		"Bash(git push *)",
	];
	if (atLeast(version, "2.1.259")) args.push("--permission-prompts", "none");
	const [provider, ...name] = run.model.split("/");
	if (name.length ? provider === "anthropic" : run.model !== "auto")
		args.push("--model", name.join("/") || run.model);
	if (run.session) args.push("--resume", run.session);
	return args;
}

async function work(
	hub: Hub,
	run: Assignment,
	ready: (send: (text: string) => void) => void,
): Promise<Ended> {
	const path = find("claude");
	const version = path && (await versionOf(path));
	if (!path || !version) return { result: "stuck", why: (await missing()) ?? "Claude Code is gone." };
	if (run.model.includes("/") && !run.model.startsWith("anthropic/"))
		run.emit({ type: "note", text: `Claude Code can't run ${run.model}, so it uses its own default model.` });
	const first = await assignment(hub, run);
	const once = async (run: Assignment) => {
		const reader = new Reader(hub, run);
		let program: Program | undefined;
		const say = (text: string) =>
			program!.write(
				JSON.stringify({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null }),
			);
		program = launch(run, path, claudeArgs(run, version), (event) => {
			// After an answer nothing more comes unless we say something, so it may leave. What was sent before
			// this is still read: ending the input doesn't drop it.
			if (reader.take(event)) program!.end();
		});
		say(first);
		ready(say);
		const { code, stderr, ended } = await program.done;
		return { reader, code, stderr, ended };
	};
	let { reader, code, stderr, ended } = await once(run);
	// A session can be gone: cleaned up, or from another machine. The files are still there.
	if (
		run.session &&
		!reader.result &&
		!run.signal.aborted &&
		/no conversation found|session.*not found/i.test(stderr + reader.trouble)
	) {
		run.emit({
			type: "note",
			text: "The earlier session is gone, so it starts over with the files as they are.",
		});
		({ reader, code, stderr, ended } = await once({ ...run, session: null }));
	}
	if (ended === "stopped") return { result: "stopped" };
	if (ended === "silent")
		return { result: "failed", why: "Claude Code said nothing for 30 minutes, so it was stopped." };
	const { result } = reader;
	if (result && !result.failed) return ending(result.text);
	const why =
		result?.text || reader.trouble || stderr.split("\n").at(-1) || `Claude Code ended with code ${code}.`;
	if (signedOut(why))
		return {
			result: "stuck",
			why: "Claude Code isn't signed in. Run `claude` in a terminal, sign in, and try again.",
		};
	if (reader.resetsAt || limited(why))
		return { result: "failed", why: oneLine(why), ...(reader.resetsAt && { retryAt: reader.resetsAt }) };
	return { result: "failed", why: oneLine(why) };
}

const kinds: Record<string, "read" | "edit" | "command"> = {
	Read: "read",
	Glob: "read",
	Grep: "read",
	LS: "read",
	Edit: "edit",
	MultiEdit: "edit",
	Write: "edit",
	NotebookEdit: "edit",
	Bash: "command",
};

/** Turns what Claude Code prints into steps. Fields it doesn't know are passed over. */
export class Reader {
	result: { text: string; failed: boolean } | null = null;
	/** The last thing that went wrong, for when there is no result. */
	trouble = "";
	resetsAt: string | null = null;
	#run: Assignment;
	#emit: (step: Step) => void;
	#session = "";
	#model = "";
	#counted = new Set<string>();
	#tokens = 0;
	#cost = 0;
	#before: { tokens: number; cost: number };
	#edits = new Map<string, Record<string, unknown>>();

	constructor(hub: Hub, run: Assignment) {
		this.#run = run;
		this.#emit = run.emit;
		// A session that goes on counts from its start, so what earlier runs of it used is taken off.
		this.#before = (run.session &&
			hub.db.get<{ tokens: number; cost: number }>(
				"SELECT total(tokens) AS tokens, total(cost) AS cost FROM runs WHERE session = ? AND id <> ?",
				run.session,
				run.id,
			)) || { tokens: 0, cost: 0 };
	}

	/** True when it has answered and waits. */
	take(event: Record<string, unknown>): boolean {
		const session = string(event.session_id);
		if (session && session !== this.#session && (event.type === "system" || event.type === "result")) {
			this.#session = session;
			this.#emit({ type: "session", id: session });
		}
		switch (event.type) {
			case "system":
				this.#system(event);
				break;
			case "stream_event":
				if (!event.parent_tool_use_id) this.#delta(record(event.event));
				break;
			case "assistant":
				this.#assistant(event);
				break;
			case "user":
				this.#user(event);
				break;
			case "rate_limit_event": {
				const limit = record(event.rate_limit_info);
				const at = number(limit.resetsAt);
				if (limit.status === "rejected" && at) this.resetsAt = new Date(at * 1000).toISOString();
				else if (limit.status !== "rejected") this.resetsAt = null;
				break;
			}
			case "result":
				this.#finish(event);
				return true;
		}
		return false;
	}

	#system(event: Record<string, unknown>) {
		if (event.subtype === "init") {
			this.#models(string(event.model));
			for (const server of Array.isArray(event.mcp_servers) ? event.mcp_servers.map(record) : [])
				if (server.name === "crosstie" && server.status === "failed")
					this.#emit({ type: "note", text: "Works without this project's memory: it didn't start." });
		} else if (event.subtype === "permission_denied") {
			this.#emit({
				type: "note",
				text: `Not allowed: ${string(event.tool_name)}. ${oneLine(string(event.message))}`,
			});
		} else if (event.subtype === "api_retry") {
			this.trouble = string(event.error).replaceAll("_", " ");
			this.#emit({
				type: "note",
				text: `The model didn't answer (${this.trouble || "no reason given"}). Tries again.`,
			});
		} else if (event.subtype === "compact_boundary") {
			this.#emit({ type: "note", text: "Its history got long, so it was summed up." });
		}
	}
	#models(model: string) {
		if (!model || model === this.#model || model === "<synthetic>") return;
		this.#model = model;
		this.#emit({ type: "model", model: `anthropic/${model}` });
	}
	#delta(event: Record<string, unknown>) {
		if (event.type !== "content_block_delta") return;
		const delta = record(event.delta);
		if (delta.type === "text_delta") this.#emit({ type: "delta", of: "said", text: string(delta.text) });
		if (delta.type === "thinking_delta")
			this.#emit({ type: "delta", of: "thinking", text: string(delta.thinking) });
	}
	#assistant(event: Record<string, unknown>) {
		const message = record(event.message);
		if (event.error) this.trouble = string(event.error).replaceAll("_", " ");
		const main = !event.parent_tool_use_id;
		if (main) this.#models(string(message.model));
		const id = string(message.id);
		// One answer comes as several of these, each with the same count.
		if (id && !this.#counted.has(id)) {
			this.#counted.add(id);
			const usage = record(message.usage);
			this.#use(number(usage.input_tokens) + number(usage.cache_creation_input_tokens), 0);
		}
		for (const part of Array.isArray(message.content) ? message.content.map(record) : []) {
			if (part.type === "text" && string(part.text).trim() && main)
				this.#emit({ type: "said", text: string(part.text) });
			if (part.type === "thinking" && string(part.thinking).trim() && main)
				this.#emit({ type: "thinking", text: string(part.thinking) });
			if (part.type === "tool_use") this.#tool(string(part.id), string(part.name), record(part.input));
		}
	}
	#tool(id: string, name: string, input: Record<string, unknown>) {
		const path = inside(this.#run, string(input.file_path ?? input.notebook_path ?? input.path));
		const kind = kinds[name] ?? (name.startsWith("mcp__crosstie") ? "memory" : "other");
		const what =
			name === "Bash"
				? string(input.command)
				: `${name.replace(/^mcp__/, "").replaceAll("__", " ")} ${path || string(input.pattern ?? input.description ?? input.query ?? input.claim ?? input.url)}`;
		if (kind === "edit") this.#edits.set(id, input);
		// An edit's text comes again as a diff.
		this.#emit({ type: "tool", id, kind, title: oneLine(what), ...(kind !== "edit" && { input }) });
	}
	#user(event: Record<string, unknown>) {
		const { content } = record(event.message);
		for (const part of Array.isArray(content) ? content.map(record) : []) {
			if (part.type !== "tool_result") continue;
			const id = string(part.tool_use_id);
			const text = Array.isArray(part.content)
				? part.content.map((one) => string(record(one).text) || `[${string(record(one).type)}]`).join("\n")
				: string(part.content);
			const ok = part.is_error !== true;
			this.#emit({ type: "tool_done", id, ok, output: output(text) });
			const input = this.#edits.get(id);
			this.#edits.delete(id);
			if (input && ok) {
				const diff = changed(input, record(event.tool_use_result));
				const path = string(input.file_path ?? input.notebook_path);
				if (diff) this.#emit({ type: "edit", id, path: inside(this.#run, path), diff });
			}
		}
	}
	#finish(event: Record<string, unknown>) {
		const failed = event.is_error === true || event.subtype !== "success";
		const errors = Array.isArray(event.errors) ? event.errors.map(string).join("\n") : "";
		this.result = { text: string(event.result) || errors || (failed ? this.trouble : ""), failed };
		let tokens = 0;
		for (const model of Object.values(record(event.modelUsage)).map(record))
			tokens +=
				number(model.inputTokens) + number(model.outputTokens) + number(model.cacheCreationInputTokens);
		const cost = number(event.total_cost_usd);
		// Versions before 2.1.277 started at zero in each run.
		const carried = this.#before.cost > 0 && cost >= this.#before.cost;
		this.#use(
			tokens - (carried ? this.#before.tokens : 0) - this.#tokens,
			cost - (carried ? this.#before.cost : 0) - this.#cost,
		);
	}
	#use(tokens: number, cost: number) {
		const more = { tokens: Math.max(0, tokens), cost: Math.max(0, cost) };
		if (!more.tokens && !more.cost) return;
		this.#tokens += more.tokens;
		this.#cost += more.cost;
		this.#emit({ type: "usage", ...more });
	}
}

/** The diff of an edit: the one Claude Code made, or one from what it was asked to change. */
function changed(input: Record<string, unknown>, result: Record<string, unknown>): string {
	const patch = Array.isArray(result.structuredPatch) ? result.structuredPatch.map(record) : [];
	if (patch.length)
		return patch
			.map((hunk) => {
				const lines = Array.isArray(hunk.lines) ? hunk.lines.map(string) : [];
				return `@@ -${number(hunk.oldStart)},${number(hunk.oldLines)} +${number(hunk.newStart)},${number(hunk.newLines)} @@\n${lines.join("\n")}`;
			})
			.join("\n");
	const hunk = (old: string, now: string) => {
		const lines = (text: string) => (text ? text.replace(/\n$/, "").split("\n") : []);
		const [a, b] = [lines(old), lines(now)];
		if (!a.length && !b.length) return "";
		const marks = [...a.map((line) => `-${line}`), ...b.map((line) => `+${line}`)];
		return `@@ -${a.length ? 1 : 0},${a.length} +${b.length ? 1 : 0},${b.length} @@\n${marks.join("\n")}`;
	};
	if (Array.isArray(input.edits))
		return input.edits
			.map((edit) => hunk(string(record(edit).old_string), string(record(edit).new_string)))
			.join("\n");
	return hunk(string(input.old_string), string(input.new_string ?? input.content ?? input.new_source));
}
