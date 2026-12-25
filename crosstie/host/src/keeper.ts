// Where the memory is: one Durable Object with one SQLite database, so whatever is settled is settled in one place.

import { DurableObject } from "cloudflare:workers";
import { createHash, randomBytes } from "node:crypto";
import { createMcpHandler, type McpHttpHandler } from "@modelcontextprotocol/server";
import { Log, nameOf, type Row, readLines, SCHEMA } from "crosstie/log";
import { answerMap } from "crosstie/map/api";
import { Memory } from "crosstie/memory";
import { Search } from "crosstie/recall";
import { serverOf } from "crosstie/server";
import type { Sql } from "crosstie/sql";
import { CHAT_INSTRUCTIONS, chatTools } from "crosstie/tools";
import type { News, SyncAsked } from "crosstie/wire";
import { sqlOf } from "./sql.ts";

/** What is given at once, so no answer is too big. */
const LINES = 1000;
const BYTES = 2_000_000;
/** How long a browser stays signed in. */
const DAYS = 30 * 24 * 3600_000;

/** Who may come in without a chat's sign-in: a computer that keeps a copy, or a browser. */
const PASSES = `
	CREATE TABLE passes (
		id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, name TEXT NOT NULL, made TEXT NOT NULL,
		until TEXT NOT NULL
	) STRICT;
`;
export type Pass = { id: number; kind: "computer" | "browser"; name: string; made: string };
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
const FOREVER = "9999";

class HostLog extends Log {
	protected override ensure(): number {
		const there = this.row();
		if (there) return there.id;
		const id = super.ensure();
		// So a computer that knew an earlier project of this name, or another host, doesn't count on from there.
		this.sql.run("UPDATE projects SET epoch = ? WHERE id = ?", randomBytes(4).readUInt32BE() + 1, id);
		return id;
	}
	get id() {
		return this.row()?.id ?? null;
	}
	start() {
		this.sql.transaction(() => this.ensure());
	}

	/** Takes what a computer has and gives what it hasn't. */
	sync({ epoch: theirs, seq, lines, repos, settles }: SyncAsked): News {
		const { events } = readLines(lines);
		return this.sql.transaction(() => {
			const project = this.ensure();
			const { epoch } = this.row()!;
			const from = theirs === epoch ? seq : 0;
			const kept =
				!settles ||
				!this.sql.all(
					"SELECT 1 FROM events WHERE project = ? AND slot = ? AND scope = 'project' AND seq > ? LIMIT 1",
					project,
					settles.slot,
					theirs === epoch ? settles.since : 0,
				).length;
			if (kept) {
				for (const { id, name } of repos)
					this.sql.run(
						"INSERT OR IGNORE INTO repos (id, project, name, path) VALUES (?, ?, ?, '')",
						id,
						project,
						name,
					);
				for (const event of events) {
					if (event.t === "seen") continue;
					const { repo: _, ...said } = event;
					this.insert(project, event, JSON.stringify(said));
				}
			}
			const rows = this.sql.all<Row>(
				"SELECT seq, repo, json FROM events WHERE project = ? AND seq > ? ORDER BY seq LIMIT ?",
				project,
				from,
				LINES + 1,
			);
			let size = 0;
			const some = rows.filter(({ json }, i) => {
				size += json.length;
				return i === 0 || (i < LINES && size < BYTES);
			});
			return {
				kept,
				epoch,
				seq: some.at(-1)?.seq ?? from,
				lines: some.map(({ repo, json }) =>
					repo === null ? json : JSON.stringify({ ...JSON.parse(json), repo }),
				),
				repos: this.repos().map(({ id, name }) => ({ id, name })),
				more: some.length < rows.length,
			};
		});
	}
}

export class Keeper extends DurableObject<Env> {
	readonly #sql: Sql;
	readonly #open = new Map<number, { log: HostLog; memory: Memory }>();
	readonly #mcp: McpHttpHandler;

	constructor(state: DurableObjectState, env: Env) {
		super(state, env);
		const sql = sqlOf(state.storage);
		this.#sql = sql;
		sql.transaction(() => {
			sql.exec("CREATE TABLE IF NOT EXISTS version (version INTEGER NOT NULL) STRICT");
			if (sql.all("SELECT 1 FROM version").length) return;
			sql.exec(SCHEMA);
			sql.exec(PASSES);
			sql.run("INSERT INTO version VALUES (1)");
		});
		this.#mcp = createMcpHandler(({ authInfo }) => {
			const { agent, origin } = authInfo!.extra as { agent: string; origin: string };
			const link = (project: string, page: string) =>
				`${origin}/?${new URLSearchParams({ project })}#page=${page}`;
			const host = {
				projects: async () => this.projects(),
				open: async (project: string) => this.#memory(project),
				start: async (project: string) => {
					if (this.#memory(project)) throw new Error("There is a project of that name.");
					new HostLog(sql, nameOf(project)).start();
				},
				link,
			};
			return serverOf(chatTools(host, { agent, trust: "agent", role: "product" }), CHAT_INSTRUCTIONS);
		});
	}

	#memory(project: string): Memory | null {
		const [row] = this.#sql.all<{ id: number; name: string }>(
			"SELECT id, name FROM projects WHERE name = ?",
			project.trim(),
		);
		if (!row) return null;
		let mine = this.#open.get(row.id);
		if (!mine) {
			const log = new HostLog(this.#sql, row.name);
			mine = { log, memory: new Memory({ log, search: new Search(this.#sql, `words_${row.id}`) }) };
			this.#open.set(row.id, mine);
		}
		return mine.memory;
	}

	projects(): { name: string; pieces: number }[] {
		return this.#sql.all(
			"SELECT name, (SELECT count(*) FROM events WHERE project = p.id AND t = 'piece') AS pieces FROM projects p ORDER BY name",
		);
	}
	sync(asked: SyncAsked): News {
		return new HostLog(this.#sql, nameOf(asked.project)).sync(asked);
	}
	mcp(request: Request, agent: string): Promise<Response> {
		const { origin } = new URL(request.url);
		return this.#mcp.fetch(request, {
			authInfo: { token: "", clientId: agent, scopes: ["memory"], extra: { agent, origin } },
		});
	}
	/** As JSON: what a page gets is made here, where the memory is. */
	async map(path: string, asked: string): Promise<{ status: number; body: string } | null> {
		const answer = await answerMap(path, new URLSearchParams(asked), {
			all: async () => this.projects(),
			open: async (name) => this.#memory(name),
		});
		return answer && { status: answer.status, body: JSON.stringify(answer.body) };
	}
	/** Changes when anything in the project does. */
	mark(project: string): string {
		return String(
			this.#sql.all(
				"SELECT max(seq) AS seq FROM events WHERE project = (SELECT id FROM projects WHERE name = ?)",
				project,
			)[0]?.seq ?? 0,
		);
	}

	/** Gives the only copy of the token: we keep its hash. */
	pass(kind: Pass["kind"], name: string): string {
		const token = randomBytes(32).toString("base64url");
		const now = new Date();
		this.#sql.run("DELETE FROM passes WHERE until < ?", now.toISOString());
		this.#sql.run(
			"INSERT INTO passes (hash, kind, name, made, until) VALUES (?, ?, ?, ?, ?)",
			hashOf(token),
			kind,
			name.slice(0, 100),
			now.toISOString(),
			kind === "browser" ? new Date(now.getTime() + DAYS).toISOString() : FOREVER,
		);
		return token;
	}
	knows(kind: Pass["kind"], token: string): boolean {
		return (
			this.#sql.all(
				"SELECT 1 FROM passes WHERE hash = ? AND kind = ? AND until > ?",
				hashOf(token),
				kind,
				new Date().toISOString(),
			).length > 0
		);
	}
	passes(): Pass[] {
		return this.#sql.all(
			"SELECT id, kind, name, made FROM passes WHERE until > ? ORDER BY made DESC",
			new Date().toISOString(),
		);
	}
	end(pass: number | string) {
		if (typeof pass === "number") this.#sql.run("DELETE FROM passes WHERE id = ?", pass);
		else this.#sql.run("DELETE FROM passes WHERE hash = ?", hashOf(pass));
	}
}
