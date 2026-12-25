// Reads the session logs that Claude Code and Codex keep on this machine, so use of a plan shows beside the rest.
// Only counts, model, time, ids and folder are taken from a line. What was said is never kept or sent anywhere.
// Formats: https://code.claude.com/docs/en/sessions and protocol.rs in github.com/openai/codex.
import { existsSync } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { setImmediate as breathe } from "node:timers/promises";
import type { Usage } from "../../shared/llm.ts";
import type { LogChoice, LogSource, LogState } from "../../shared/logs.ts";
import { type Cost, costOf } from "../../shared/price.ts";
import type { Hub } from "../hub.ts";

import { anthropicUsage } from "../providers/anthropic.ts";
import { catalog, matcher } from "../providers/catalog.ts";
import { checkQuotas } from "./quotas.ts";

const EVERY = 60_000;
const CHUNK = 1 << 20;
/** A longer line holds pictures. Counts stand on lines of their own size. */
const LONGEST = 64 << 20;
const sources: LogSource[] = ["claude-code", "codex"];

export function folderOf(source: LogSource): string {
	if (source === "codex") return join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions");
	return join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
}

type Progress = { done: number; total: number };
type Reading = {
	now: Partial<Record<LogSource, Progress>>;
	problems: Partial<Record<LogSource, string>>;
	turn: Promise<void>;
};
const readings = new WeakMap<Hub, Reading>();
const readingOf = (hub: Hub) => {
	let reading = readings.get(hub);
	if (!reading) {
		reading = { now: {}, problems: {}, turn: Promise.resolve() };
		readings.set(hub, reading);
	}
	return reading;
};
const choice = (hub: Hub) => hub.db.setting<LogChoice>("logs", {});

export function logStates(hub: Hub): LogState[] {
	const { now, problems } = readingOf(hub);
	return sources.map((source) => {
		const folder = folderOf(source);
		return {
			source,
			on: choice(hub)[source] ?? null,
			folder,
			found: existsSync(folder),
			requests: hub.db.get<{ n: number }>(
				"SELECT total(requests) AS n FROM usage_hours WHERE source = ?",
				source,
			)!.n,
			reading: now[source] ?? null,
			readAt: hub.db.get<{ at: string | null }>(
				"SELECT max(read_at) AS at FROM log_files WHERE source = ?",
				source,
			)!.at,
			problem: problems[source] ?? null,
		};
	});
}

export function chooseLogs(hub: Hub, change: LogChoice) {
	hub.db.set("logs", { ...choice(hub), ...change });
	hub.bus.tell("logs");
	void readLogs(hub);
}

/** Takes out everything that was read from one program's logs, and stops reading them. */
export async function forgetLogs(hub: Hub, source: LogSource) {
	hub.db.set("logs", { ...choice(hub), [source]: false });
	// What is being read now stops at its next piece, and must not add rows afterwards.
	await readingOf(hub).turn;
	hub.db.tx(() => {
		hub.db.run("DELETE FROM ledger WHERE source = ?", source);
		hub.db.run("DELETE FROM log_files WHERE source = ?", source);
	});
	hub.bus.tell("logs");
	hub.bus.tell("usage");
}

/** Reads what is new, now and every minute, for as long as the hub runs. */
export function startLogs(hub: Hub) {
	void readLogs(hub);
	const timer = setInterval(() => void readLogs(hub), EVERY);
	timer.unref();
	hub.onClose(() => {
		clearInterval(timer);
		return readingOf(hub).turn;
	});
}

/** One round over the logs a person allowed. Rounds follow each other, so asking twice does no harm. */
export function readLogs(hub: Hub): Promise<void> {
	const reading = readingOf(hub);
	reading.turn = reading.turn.then(async () => {
		for (const source of sources) {
			if (hub.closing.aborted || !choice(hub)[source]) continue;
			try {
				await readSource(hub, source, reading);
				delete reading.problems[source];
			} catch (error) {
				if (hub.closing.aborted) return;
				reading.problems[source] =
					`Couldn't read ${folderOf(source)}: ${error instanceof Error ? error.message : error}`;
			}
			if (reading.now[source]) {
				delete reading.now[source];
				hub.bus.tell("logs");
			}
		}
	});
	return reading.turn;
}

type File = { path: string; size: number; inode: string };
type Place = {
	inode: string;
	size: number;
	offset: number;
	state: string;
	thread: string | null;
	root: string | null;
};

async function readSource(hub: Hub, source: LogSource, reading: Reading) {
	const files: (File & { place: Place | undefined })[] = [];
	for (const path of await logsIn(folderOf(source))) {
		const info = await stat(path).catch(() => null);
		if (!info?.isFile()) continue;
		const file = { path, size: info.size, inode: `${info.dev}:${info.ino}` };
		const place = hub.db.get<Place>(
			"SELECT inode, size, offset, state, thread, root FROM log_files WHERE path = ?",
			path,
		);
		if (place && place.inode === file.inode && place.size === file.size) continue;
		// Shorter than what was read, or another file: from the start. Rows that are there already aren't added again.
		const same = place && place.inode === file.inode && file.size >= place.offset;
		files.push({ ...file, place: same ? place : undefined });
	}
	if (!files.length) return;
	const progress = {
		done: 0,
		total: files.reduce((sum, file) => sum + file.size - (file.place?.offset ?? 0), 0),
	};
	reading.now[source] = progress;
	let told = 0;
	let added = 0;
	const priced = prices(hub, source === "codex" ? "openai" : "anthropic");
	// A fork comes after the session it was made from, and Codex's file names start with their time.
	for (const file of files) {
		await readFile(hub, source, file, priced, (bytes, rows) => {
			progress.done += bytes;
			added += rows;
			if (Date.now() - told < 500) return;
			told = Date.now();
			hub.bus.tell("logs");
			if (added) hub.bus.tell("usage");
			added = 0;
		});
		if (hub.closing.aborted || !choice(hub)[source]) break;
	}
	if (added) hub.bus.tell("usage");
	checkQuotas(hub);
}

async function logsIn(folder: string): Promise<string[]> {
	const out: string[] = [];
	const walk = async (at: string, depth: number) => {
		// Links aren't followed: they could lead round in a circle.
		const entries = await readdir(at, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT" || depth > 0) return [];
			throw error;
		});
		for (const entry of entries) {
			if (entry.isDirectory() && depth < 8) await walk(join(at, entry.name), depth + 1);
			else if (entry.isFile() && entry.name.endsWith(".jsonl")) out.push(join(at, entry.name));
		}
	};
	await walk(folder, 0);
	return out.sort();
}

/** `answer`: the id it came under, when the log says it. */
type Row = {
	ref: string;
	answer?: string;
	at: string;
	model: string;
	session: string;
	folder: string;
	used: Usage;
};
type Priced = (model: string, used: Usage) => Cost;
type State = { model?: string; folder?: string; totals?: Usage; ours?: boolean };
type Where = { state: State; thread: string | null; root: string | null };

async function readFile(
	hub: Hub,
	source: LogSource,
	file: File & { place: Place | undefined },
	cost: Priced,
	onRead: (bytes: number, rows: number) => void,
) {
	const { place } = file;
	const where: Where = {
		state: place ? (JSON.parse(place.state) as State) : {},
		thread: place?.thread ?? null,
		root: place?.root ?? null,
	};
	const read = source === "codex" ? codexLine : claudeLine;
	const project = projects(hub);
	const handle = await open(file.path, "r").catch((error: NodeJS.ErrnoException) => {
		// Cleaned up since we looked.
		if (error.code === "ENOENT") return null;
		throw error;
	});
	if (!handle) return;
	try {
		let offset = place?.offset ?? 0;
		/** Read, but without the end of its line. */
		let held: Buffer[] = [];
		let holds = 0;
		let skipping = false;
		const buffer = Buffer.allocUnsafe(CHUNK);
		let position = offset;
		for (;;) {
			if (hub.closing.aborted || !choice(hub)[source]) return;
			const { bytesRead } = await handle.read(buffer, 0, CHUNK, position);
			position += bytesRead;
			const chunk = buffer.subarray(0, bytesRead);
			const end = chunk.lastIndexOf(10);
			const rows: Row[] = [];
			if (end >= 0) {
				const whole = Buffer.concat([...held, chunk.subarray(0, end)]);
				let from = skipping ? whole.indexOf(10) + 1 || whole.length : 0;
				while (from < whole.length) {
					let to = whole.indexOf(10, from);
					if (to < 0) to = whole.length;
					const row = read(whole.subarray(from, to), where, hub);
					if (row) rows.push(row);
					from = to + 1;
				}
				held = [Buffer.from(chunk.subarray(end + 1))];
				holds = held[0]!.length;
				skipping = false;
				offset = position - holds;
			} else if (bytesRead) {
				if (holds + bytesRead > LONGEST) skipping = true;
				held = skipping ? [] : [...held, Buffer.from(chunk)];
				holds = skipping ? 0 : holds + bytesRead;
			}
			// The rows and the place they were read up to, together: after a crash neither is missing.
			hub.db.tx(() => {
				for (const row of rows) add(hub, source, row, cost, project(row.folder));
				hub.db.run(
					`INSERT INTO log_files (path, source, inode, size, offset, state, thread, root, read_at)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (path) DO UPDATE SET inode = excluded.inode,
						size = excluded.size, offset = excluded.offset, state = excluded.state,
						thread = excluded.thread, root = excluded.root, read_at = excluded.read_at`,
					file.path,
					source,
					file.inode,
					// Only at the end does the size say that there is nothing new.
					bytesRead ? -1 : position,
					offset,
					JSON.stringify(where.state),
					where.thread,
					where.root,
					hub.now().toISOString(),
				);
			});
			onRead(bytesRead, rows.length);
			if (!bytesRead) return;
			await breathe();
		}
	} finally {
		await handle.close();
	}
}

/** Adds a request, or raises the counts of one: a message is written several times while it streams. */
function add(hub: Hub, source: LogSource, row: Row, price: Priced, project: string) {
	const { used } = row;
	const provider = source === "codex" ? "openai" : "anthropic";
	const known = hub.db.get<{
		id: number;
		input: number;
		output: number;
		cache_read: number;
		cache_write: number;
		cost: number;
	}>(
		"SELECT id, input, output, cache_read, cache_write, cost FROM ledger WHERE source = ? AND source_ref = ?",
		source,
		row.ref,
	);
	if (known) {
		if (
			used.output <= known.output &&
			used.input <= known.input &&
			used.cacheRead <= known.cache_read &&
			used.cacheWrite <= known.cache_write
		)
			return;
		const most: Usage = {
			...used,
			input: Math.max(used.input, known.input),
			output: Math.max(used.output, known.output),
			cacheRead: Math.max(used.cacheRead, known.cache_read),
			cacheWrite: Math.max(used.cacheWrite, known.cache_write),
		};
		const { cost, unpriced } = price(row.model, most);
		hub.db.run(
			"UPDATE ledger SET input = ?, output = ?, cache_read = ?, cache_write = ?, cost = ?, unpriced = ? WHERE id = ?",
			most.input,
			most.output,
			most.cacheRead,
			most.cacheWrite,
			Math.max(cost, known.cost),
			+unpriced,
			known.id,
		);
		return;
	}
	// It went through the hub, so it is in the ledger already, and with what was really paid.
	if (row.answer && hub.db.get("SELECT 1 FROM ledger WHERE answer = ? LIMIT 1", row.answer)) return;
	const { cost, unpriced } = price(row.model, used);
	hub.db.run(
		`INSERT INTO ledger (at, source, source_ref, model, provider, who_type, who_id, project,
			input, output, cache_read, cache_write, cost, unpriced, paid, status)
		VALUES (?, ?, ?, ?, ?, 'system', ?, ?, ?, ?, ?, ?, ?, ?, 0, 'ok')`,
		row.at,
		source,
		row.ref,
		`${provider}/${row.model}`,
		provider,
		row.session,
		project || null,
		used.input,
		used.output,
		used.cacheRead,
		used.cacheWrite,
		cost,
		+unpriced,
	);
}

/** A folder's project on the board, also for a task's own worktree. Else the folder itself. */
function projects(hub: Hub): (folder: string) => string {
	const known = hub.db.all<{ id: string; path: string }>(
		"SELECT id, path FROM projects ORDER BY length(path) DESC",
	);
	const trees = join(hub.home, "worktrees") + sep;
	return (folder) => {
		if (folder.startsWith(trees)) {
			const id = folder.slice(trees.length).split(sep)[0]!;
			if (known.some((project) => project.id === id)) return id;
		}
		return known.find(({ path }) => folder === path || folder.startsWith(path + sep))?.id ?? folder;
	};
}

const unknown = { price: { input: null, output: null, cacheRead: null, cacheWrite: null } };
/** What it would have cost at the price of the API. */
function prices(hub: Hub, provider: string): Priced {
	const match = matcher(catalog(hub).entries, provider);
	const found = new Map<string, ReturnType<typeof match>>();
	return (model, used) => {
		if (!found.has(model)) found.set(model, match(model));
		return costOf(found.get(model) ?? unknown, used);
	};
}

const count = (value: unknown) =>
	typeof value === "number" && value > 0 && Number.isFinite(value) ? Math.round(value) : 0;
const text = (value: unknown) => (typeof value === "string" ? value : "");
const object = (value: unknown): Record<string, unknown> =>
	value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const time = (value: unknown) => {
	const at = Date.parse(text(value));
	return Number.isNaN(at) ? "" : new Date(at).toISOString();
};
const parse = (line: Buffer) => {
	try {
		return object(JSON.parse(line.toString("utf8")));
	} catch {
		// Half a line from a crash, or a format we don't know.
		return {};
	}
};

function claudeLine(line: Buffer): Row | null {
	// Most lines are something else, and long.
	if (!line.includes('"usage"') || !line.includes('"assistant"')) return null;
	const entry = parse(line);
	const message = object(entry.message);
	const usage = object(message.usage);
	const at = time(entry.timestamp);
	const model = text(message.model);
	const id = text(message.id);
	if (entry.type !== "assistant" || !at || !id || !model || model === "<synthetic>") return null;
	return {
		// A session that is continued or forked copies its messages into a new file, with the same ids.
		ref: `${id}:${text(entry.requestId)}`,
		answer: id,
		at,
		model,
		session: text(entry.sessionId),
		folder: text(entry.cwd),
		used: anthropicUsage(usage),
	};
}

function codexLine(line: Buffer, where: Where, hub: Hub): Row | null {
	const { state } = where;
	const about = line.subarray(0, 200);
	if (!where.thread && about.includes('"session_meta"')) {
		const meta = object(parse(line).payload);
		where.thread = text(meta.id) || null;
		state.folder = text(meta.cwd) || state.folder;
		// Codex notes no ids of answers, but where it sent the session. This is the name Settings gives the hub.
		state.ours = text(meta.model_provider) === "roundhouse";
		const parent = text(meta.forked_from_id);
		where.root = parent
			? (hub.db.get<{ root: string | null }>("SELECT root FROM log_files WHERE thread = ? LIMIT 1", parent)
					?.root ?? parent)
			: where.thread;
		return null;
	}
	if (about.includes('"turn_context"')) {
		const context = object(parse(line).payload);
		state.model = text(context.model) || state.model;
		state.folder = text(context.cwd) || state.folder;
		return null;
	}
	if (state.ours || !line.includes('"token_count"')) return null;
	const entry = parse(line);
	const payload = object(entry.payload);
	const info = object(payload.info);
	const at = time(entry.timestamp);
	if (entry.type !== "event_msg" || payload.type !== "token_count" || !at || !info.total_token_usage)
		return null;
	const total = object(info.total_token_usage);
	const now = used(total);
	const before = state.totals;
	// The same totals come again when only the plan's limits changed.
	const grown = before && {
		input: now.input - before.input,
		output: now.output - before.output,
		cacheRead: now.cacheRead - before.cacheRead,
		cacheWrite: now.cacheWrite - before.cacheWrite,
	};
	state.totals = now;
	const fell = grown && Object.values(grown).some((value) => value < 0);
	const more = !grown || fell ? (info.last_token_usage ? used(object(info.last_token_usage)) : now) : grown;
	if (!(more.input + more.output + more.cacheRead + more.cacheWrite)) return null;
	const thread = where.root ?? where.thread ?? "";
	return {
		// A fork starts with a copy of its parent's lines: the same totals under the same root are the same request.
		ref: `${thread}:${count(total.input_tokens)}:${count(total.output_tokens)}`,
		at,
		model: state.model ?? "unknown",
		session: where.thread ?? "",
		folder: state.folder ?? "",
		used: more,
	};
}
/** Codex counts cached tokens as part of the input. Thinking is part of the output. */
function used(usage: Record<string, unknown>): Usage {
	const cacheRead = count(usage.cached_input_tokens);
	const cacheWrite = count(usage.cache_write_input_tokens);
	return {
		input: Math.max(0, count(usage.input_tokens) - cacheRead - cacheWrite),
		output: count(usage.output_tokens),
		cacheRead,
		cacheWrite,
	};
}
