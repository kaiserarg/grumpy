// Conversations. An answer is written here, in the hub, whether or not a page is looking: pages only watch.

import type { SQLInputValue } from "node:sqlite";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";
import {
	type Again,
	type Behind,
	type Change,
	type ChatMessage,
	type Conversation,
	type Grown,
	roughTokens,
	type Say,
	type Start,
	type Thread,
	titleOf,
} from "../../shared/chat.ts";
import type { Decision, Kind, Message, Part, Stop } from "../../shared/llm.ts";
import { dispatch } from "../dispatch.ts";
import type { Hub } from "../hub.ts";
import { models } from "../providers/models.ts";
import { feedback } from "../router/learn.ts";
import { token } from "../secrets.ts";

type ConversationRow = {
	id: string;
	title: string;
	model: string;
	private: number;
	updated_at: string;
	writing: number;
};
type MessageRow = {
	id: number;
	body: string;
	decision: string | null;
	ledger: number | null;
	error: string | null;
	created_at: string;
	state: ChatMessage["state"];
	model: string | null;
	ms: number | null;
	stop: Stop | null;
	note: string | null;
	rating: ChatMessage["rating"];
	cost: number | null;
	unpriced: number | null;
	paid: number | null;
};

/** An answer on its way. The database gets it every second; this has all of it. */
type Live = {
	message: number;
	text: string;
	thinking: string;
	waiting: string | null;
	model: string | null;
	stop: AbortController;
	ended: Promise<void>;
};

/** How long a deleted conversation can still come back. */
const keepDeleted = 60 * 60_000;
const hubClosed = JSON.stringify({
	code: "stopped",
	message: "The hub closed while this was being written.",
});
const columns = `c.id, c.title, c.model, c.private, c.updated_at,
	EXISTS (SELECT 1 FROM messages w WHERE w.conversation = c.id AND w.state = 'writing') writing`;

const toConversation = (row: ConversationRow): Conversation => ({
	id: row.id,
	title: row.title,
	model: row.model,
	private: !!row.private,
	updatedAt: row.updated_at,
	writing: !!row.writing,
});
const textOf = (message: Message, type: "text" | "thinking" = "text") =>
	message.content.map((part) => (part.type === type ? part.text : "")).join("");
const words = (text: string) => text.match(/\S+/g)?.length ?? 0;
const refuse = (status: 400 | 404 | 409, message: string) => {
	throw new HTTPException(status, { message });
};

export class Chats {
	#hub: Hub;
	#live = new Map<string, Live>();

	constructor(hub: Hub) {
		this.#hub = hub;
		// Whatever was being written when the hub last stopped won't go on.
		hub.db.run("UPDATE messages SET state = 'stopped', error = ? WHERE state = 'writing'", hubClosed);
		this.#purge();
		hub.onClose(() => Promise.all([...this.#live.values()].map((live) => live.ended)));
	}

	/** Newest first. `search` looks in titles and in what was said. */
	list(search = ""): Conversation[] {
		const like = `%${search.trim().replace(/[\\%_]/g, "\\$&")}%`;
		const found = search.trim()
			? `AND (c.title LIKE ? ESCAPE '\\' OR EXISTS (
				SELECT 1 FROM messages m, json_each(m.body, '$.content') p
				WHERE m.conversation = c.id AND m.cut IS NULL
					AND p.value ->> 'type' = 'text' AND p.value ->> 'text' LIKE ? ESCAPE '\\'))`
			: "";
		return this.#hub.db
			.all<ConversationRow>(
				`SELECT ${columns} FROM conversations c WHERE c.deleted_at IS NULL ${found}
				ORDER BY c.updated_at DESC, c.rowid DESC LIMIT 1000`,
				...(found ? [like, like] : []),
			)
			.map(toConversation);
	}

	thread(id: string): Thread {
		const conversation = this.#conversation(id);
		const live = this.#live.get(id);
		let characters = 0;
		let images = 0;
		const messages = this.#rows(id).map((row): ChatMessage => {
			const body = JSON.parse(row.body) as Message;
			const now = live?.message === row.id ? live : null;
			const text = now?.text ?? textOf(body);
			const pictures = body.content.filter((part) => part.type === "image").length;
			characters += text.length;
			images += pictures;
			return {
				id: row.id,
				role: body.role === "user" ? "user" : "assistant",
				text,
				images: pictures,
				state: row.state,
				error: row.error ? JSON.parse(row.error) : null,
				stop: row.stop,
				at: row.created_at,
				model: now?.model ?? row.model,
				cost: row.cost,
				unpriced: !!row.unpriced,
				paid: row.paid !== 0,
				ms: row.ms,
				rating: row.rating,
				thinking: now && !now.text ? words(now.thinking) : 0,
				waiting: now?.waiting ?? null,
			};
		});
		return { ...conversation, messages, tokens: roughTokens(characters, images) };
	}

	start(what: z.output<typeof Start>): { id: string } {
		const { db, now } = this.#hub;
		this.#checkModel(what.model, what.private);
		const id = token();
		const at = now().toISOString();
		db.tx(() => {
			db.run(
				"INSERT INTO conversations (id, title, model, private, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
				id,
				what.text.trim() ? titleOf(what.text) : "An image",
				what.model,
				+what.private,
				at,
				at,
			);
			this.#ask(id, what);
		});
		this.#answer(id);
		return { id };
	}

	say(id: string, what: z.output<typeof Say>) {
		this.#idle(id);
		this.#ask(id, what);
		this.#answer(id);
	}

	/** Changes the last question and answers it anew. Its images stay. */
	edit(id: string, text: string): { cut: string } {
		this.#idle(id);
		const rows = this.#rows(id);
		const last =
			rows.findLast((row) => this.#role(row) === "user") ?? refuse(409, "There is nothing to edit.")!;
		const images = (JSON.parse(last.body) as Message).content.filter((part) => part.type === "image");
		if (!text.trim() && !images.length) refuse(400, "There is nothing to send.");
		const cut = this.#hub.db.tx(() => {
			const made = this.#cut(id, last.id, last.id);
			this.#ask(id, { text, images });
			return made;
		});
		this.#answer(id);
		return { cut };
	}

	/** Answers the last question again. `cut` brings the old answer back. */
	again(id: string, how: z.output<typeof Again>): { cut: string | null } {
		const conversation = this.#idle(id);
		const rows = this.#rows(id);
		const question =
			rows.findLast((row) => this.#role(row) === "user") ?? refuse(409, "There is nothing to answer.")!;
		if (how.model) this.#checkModel(how.model, conversation.private);
		const old = rows.find((row) => row.id > question.id);
		let avoid: string[] = [];
		if (how.another) {
			// Everything that had a go at this question, not only the last one.
			const tried = this.#hub.db.all<{ model: string }>(
				`SELECT DISTINCT model FROM messages WHERE conversation = ? AND id > ? AND model IS NOT NULL
				AND json_extract(body, '$.role') = 'assistant'`,
				id,
				question.id,
			);
			avoid = tried.map((row) => row.model);
		}
		if (old?.ledger && old.state === "done" && (how.another || (how.model && how.model !== old.model)))
			feedback(this.#hub, old.ledger, "retry");
		const cut = old ? this.#cut(id, old.id, question.id) : null;
		this.#answer(id, { model: how.another ? "auto" : how.model, avoid });
		return { cut };
	}

	/** Takes back an edit or a retry, unless the conversation went on since. */
	async undo(id: string, cut: string) {
		this.#conversation(id);
		const { db, bus } = this.#hub;
		const first = db.get<{ id: number | null; asked: number }>(
			`SELECT min(id) id, sum(json_extract(body, '$.role') = 'user') asked FROM messages WHERE conversation = ? AND cut = ?`,
			id,
			cut,
		);
		if (!first?.id) return refuse(409, "That can't be brought back any more.");
		const since = this.#rows(id).filter((row) => row.id > first.id!);
		if (since.filter((row) => this.#role(row) === "user").length > first.asked)
			refuse(409, "The conversation went on since, so that stays as it is.");
		await this.stop(id);
		db.tx(() => {
			db.run("DELETE FROM messages WHERE conversation = ? AND id > ? AND cut IS NULL", id, first.id!);
			db.run("UPDATE messages SET cut = NULL WHERE conversation = ? AND cut = ?", id, cut);
		});
		bus.tell("conversations", id);
	}

	/** Keeps what was written. Returns once it is saved. */
	async stop(id: string) {
		const live = this.#live.get(id);
		live?.stop.abort();
		await live?.ended;
	}

	change(id: string, what: z.output<typeof Change>) {
		const before = this.#conversation(id);
		const { db, bus } = this.#hub;
		const stays = what.private ?? before.private;
		let model = what.model ?? before.model;
		if (what.model) this.#checkModel(what.model, stays);
		else if (stays && model !== "auto" && !models(this.#hub).find((one) => one.id === model)?.local)
			model = "auto"; // it was a cloud model, and this conversation just became private
		db.run(
			"UPDATE conversations SET title = ?, model = ?, private = ? WHERE id = ?",
			what.title ?? before.title,
			model,
			+stays,
			id,
		);
		// What the provider has can't be taken back, but it says no more, and no other cloud model takes over.
		const live = this.#live.get(id);
		if (stays && !before.private && !models(this.#hub).find((one) => one.id === live?.model)?.local)
			live?.stop.abort();
		bus.tell("conversations", id);
	}

	async remove(id: string) {
		this.#conversation(id);
		await this.stop(id);
		this.#purge();
		this.#hub.db.run(
			"UPDATE conversations SET deleted_at = ? WHERE id = ?",
			this.#hub.now().toISOString(),
			id,
		);
		this.#hub.bus.tell("conversations", id);
	}
	restore(id: string) {
		const { changes } = this.#hub.db.run("UPDATE conversations SET deleted_at = NULL WHERE id = ?", id);
		if (!changes) refuse(404, "That conversation is gone.");
		this.#hub.bus.tell("conversations", id);
	}

	rate(id: string, message: number, rating: -1 | 0 | 1) {
		const row = this.#message(id, message);
		if (!row.ledger) refuse(409, "Only a finished answer can be rated.");
		this.#hub.db.run("UPDATE messages SET rating = ? WHERE id = ?", rating, message);
		feedback(this.#hub, row.ledger!, rating === 1 ? "up" : rating === -1 ? "down" : "none");
		this.#hub.bus.tell("conversations", id);
	}

	behind(id: string, message: number): Behind {
		const row = this.#message(id, message);
		const used = row.ledger
			? this.#hub.db.get<{
					input: number;
					output: number;
					cache_read: number;
					cache_write: number;
					first_ms: number | null;
					total_ms: number | null;
					kind: Kind | null;
				}>(
					"SELECT kind, input, output, cache_read, cache_write, first_ms, total_ms FROM ledger WHERE id = ?",
					row.ledger,
				)
			: undefined;
		return {
			decision: row.decision ? (JSON.parse(row.decision) as Decision) : null,
			ledger: used ? row.ledger : null,
			kind: used?.kind ?? null,
			note: row.note,
			thinking: textOf(JSON.parse(row.body) as Message, "thinking"),
			tokens: used
				? {
						input: used.input + used.cache_read + used.cache_write,
						output: used.output,
						cached: used.cache_read,
					}
				: null,
			firstMs: used?.first_ms ?? null,
			totalMs: used?.total_ms ?? row.ms,
		};
	}

	image(id: string, message: number, index: number) {
		const images = (JSON.parse(this.#message(id, message).body) as Message).content.filter(
			(part) => part.type === "image",
		);
		return images[index] ?? refuse(404, "That image is gone.")!;
	}

	#conversation(id: string): Conversation {
		const row =
			this.#hub.db.get<ConversationRow>(
				`SELECT ${columns} FROM conversations c WHERE c.id = ? AND c.deleted_at IS NULL`,
				id,
			) ?? refuse(404, "That conversation isn't here. It may have been deleted.")!;
		return toConversation(row);
	}
	#idle(id: string): Conversation {
		const conversation = this.#conversation(id);
		if (this.#live.has(id)) refuse(409, "An answer is still being written. Stop it first.");
		return conversation;
	}
	#rows(id: string): MessageRow[] {
		return this.#hub.db.all<MessageRow>(
			`SELECT m.*, l.cost, l.paid, l.unpriced FROM messages m LEFT JOIN ledger l ON l.id = m.ledger
			WHERE m.conversation = ? AND m.cut IS NULL ORDER BY m.id`,
			id,
		);
	}
	#message(id: string, message: number): MessageRow {
		this.#conversation(id);
		return (
			this.#hub.db.get<MessageRow>("SELECT * FROM messages WHERE conversation = ? AND id = ?", id, message) ??
			refuse(404, "That message is gone.")!
		);
	}
	#role = (row: MessageRow) => (JSON.parse(row.body) as Message).role;

	#checkModel(id: string, stays: boolean) {
		if (id === "auto") return;
		const model = models(this.#hub).find((one) => one.id === id);
		if (!model?.enabled) refuse(400, "That model isn't available any more. Choose another.");
		if (stays && !model!.local)
			refuse(400, `${model!.label} runs in the cloud, and this conversation stays on this machine.`);
	}

	#ask(id: string, what: { text: string; images: ({ mime: string; data: string } | Part)[] }) {
		const { db, now } = this.#hub;
		const content = [
			...what.images.map((image) => ({ type: "image", ...image })),
			...(what.text.trim() ? [{ type: "text", text: what.text.trim() }] : []),
		] as Part[];
		const at = now().toISOString();
		db.run(
			"INSERT INTO messages (conversation, body, created_at) VALUES (?, ?, ?)",
			id,
			JSON.stringify({ role: "user", content } satisfies Message),
			at,
		);
		db.run("UPDATE conversations SET updated_at = ? WHERE id = ?", at, id);
	}

	/** Puts message `from` and all after it aside. What was put aside for earlier questions goes for good. */
	#cut(id: string, from: number, question: number): string {
		const { db } = this.#hub;
		const cut = token();
		db.tx(() => {
			db.run("DELETE FROM messages WHERE conversation = ? AND cut IS NOT NULL AND id < ?", id, question);
			db.run("UPDATE messages SET cut = ? WHERE conversation = ? AND id >= ? AND cut IS NULL", cut, id, from);
		});
		return cut;
	}

	/** What the model gets to read. */
	#history(id: string): Message[] {
		const history: Message[] = [];
		for (const row of this.#rows(id)) {
			const message = JSON.parse(row.body) as Message;
			if (!message.content.length || row.state === "writing") continue;
			// After an answer that never came there are two questions in a row, which some local models refuse.
			const last = history.at(-1);
			if (last?.role === "user" && message.role === "user") last.content.push(...message.content);
			else history.push(message);
		}
		return history;
	}

	#answer(id: string, how: { model?: string; avoid?: string[] } = {}) {
		const { db, now, bus } = this.#hub;
		const conversation = this.#conversation(id);
		const messages = this.#history(id);
		const { id: message } = db.run(
			"INSERT INTO messages (conversation, body, created_at, state) VALUES (?, ?, ?, 'writing')",
			id,
			JSON.stringify({ role: "assistant", content: [] } satisfies Message),
			now().toISOString(),
		);
		const live: Live = {
			message,
			text: "",
			thinking: "",
			waiting: null,
			model: null,
			stop: new AbortController(),
			ended: Promise.resolve(),
		};
		this.#live.set(id, live);
		live.ended = this.#write(id, live, {
			model: how.model ?? conversation.model,
			avoid: how.avoid,
			messages,
			private: conversation.private,
			thread: id,
			who: { type: "chat", id },
			signal: live.stop.signal,
		});
		bus.tell("conversations", id);
	}

	async #write(id: string, live: Live, request: Parameters<typeof dispatch>[1]) {
		const { db, bus, now } = this.#hub;
		const started = performance.now();
		const names = new Map(models(this.#hub).map((model) => [model.id, model.label]));
		let told = 0;
		const tell = () => {
			bus.tell("answers", id, {
				id: live.message,
				at: told,
				text: live.text.slice(told),
				thinking: live.text ? 0 : words(live.thinking),
				model: live.model,
				waiting: live.waiting,
			} satisfies Grown);
			told = live.text.length;
		};
		const written = (): Message => ({
			role: "assistant",
			content: live.text ? [{ type: "text", text: live.text }] : [],
		});
		const set = (values: Record<string, SQLInputValue>) =>
			db.run(
				`UPDATE messages SET ${Object.keys(values)
					.map((name) => `${name} = ?`)
					.join(", ")} WHERE id = ?`,
				...Object.values(values),
				live.message,
			);

		// Many small pieces become a few events, and fewer writes.
		let telling: NodeJS.Timeout | undefined;
		const saving = setInterval(() => set({ body: JSON.stringify(written()) }), 1000);
		const soon = () => {
			telling ??= setTimeout(() => {
				telling = undefined;
				tell();
			}, 40);
		};
		const notes: string[] = [];
		let end: Record<string, SQLInputValue> | undefined;
		try {
			for await (const event of dispatch(this.#hub, request)) {
				if (event.type === "routed") {
					live.model = event.decision.chosen;
					set({ decision: JSON.stringify(event.decision), model: live.model });
					soon();
				} else if (event.type === "switched") {
					const [from, to] = [names.get(event.from) ?? event.from, names.get(event.to) ?? event.to];
					notes.push(`${from} couldn't answer, so ${to} did. ${event.why}`);
					live.model = event.to;
					live.thinking = "";
					live.waiting = null;
					set({ note: notes.join("\n"), model: live.model });
					soon();
				} else if (event.type === "secrets") {
					const found = `${event.count === 1 ? "A secret" : `${event.count} secrets`} in this conversation (${event.kinds.join(", ")})`;
					notes.push(
						event.kept
							? `${found} stayed here. The model got a stand-in instead.`
							: `${found} went to the provider. Settings can have secrets replaced.`,
					);
					set({ note: notes.join("\n") });
					soon();
				} else if (event.type === "waiting") {
					live.waiting = event.why;
					soon();
				} else if (event.type === "text") {
					live.waiting = null;
					live.text += event.text;
					soon();
				} else if (event.type === "thinking") {
					live.waiting = null;
					live.thinking += event.text;
					if (!live.text) soon();
				} else if (event.type === "done") {
					const answer = textOf(event.message);
					// The parts and the whole should be the same. If not, the whole is what the model will be shown next.
					if (answer && answer !== live.text) live.text = answer;
					end = {
						state: "done",
						body: JSON.stringify(event.message),
						model: event.model,
						ledger: event.ledger,
						stop: event.stop,
						note: [...notes, ...(event.note ? [event.note] : [])].join("\n") || null,
					};
				} else if (event.type === "error") {
					const { type: _, ...error } = event;
					end =
						event.code === "stopped"
							? {
									state: "stopped",
									body: JSON.stringify(written()),
									error: live.stop.signal.aborted ? null : hubClosed,
								}
							: { state: "failed", body: JSON.stringify(written()), error: JSON.stringify(error) };
				}
			}
		} catch (error) {
			console.error(error);
			end = undefined;
		} finally {
			clearTimeout(telling);
			clearInterval(saving);
			end ??= {
				state: "failed",
				body: JSON.stringify(written()),
				error: JSON.stringify({ code: "unknown", message: "Something went wrong in the hub." }),
			};
			db.tx(() => {
				set({ ...end!, ms: Math.round(performance.now() - started) });
				db.run("UPDATE conversations SET updated_at = ? WHERE id = ?", now().toISOString(), id);
			});
			this.#live.delete(id);
			tell();
			bus.tell("conversations", id);
		}
	}

	#purge() {
		const before = new Date(this.#hub.now().getTime() - keepDeleted).toISOString();
		this.#hub.db.run("DELETE FROM conversations WHERE deleted_at < ?", before);
	}
}
