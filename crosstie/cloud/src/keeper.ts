// One person's memory: a Durable Object of their own with a SQLite database of its own, so whatever is settled is
// settled in one place, and nobody else's is ever in reach. Only a sign-in leads to it.

import { DurableObject } from "cloudflare:workers";
import { createHash, randomBytes } from "node:crypto";
import { createMcpHandler, type McpHttpHandler } from "@modelcontextprotocol/server";
import type { NewEvent } from "crosstie/events";
import { Log, nameOf, type Row, readLines, SCHEMA, type Settles } from "crosstie/log";
import { answerMap } from "crosstie/map/api";
import { Memory } from "crosstie/memory";
import { Search } from "crosstie/recall";
import { serverOf } from "crosstie/server";
import type { Sql } from "crosstie/sql";
import { CHAT_INSTRUCTIONS, chatTools } from "crosstie/tools";
import type { Event } from "crosstie/types";
import type { News, SyncAsked } from "crosstie/wire";
import { sqlOf } from "./sql.ts";
import { isActive, type Paid, paidWith } from "./stripe.ts";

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
export type Pass = { id: number; kind: "computer" | "browser" | "code"; name: string; made: string };
/** For one computer to connect with, while someone looks at the page that shows it. */
const CODE = 10 * 60_000;
const DAY = 24 * 3600_000;
export type About = {
	/** Whoever runs this lets them in for nothing. */
	free?: boolean;
	/** A payment that was begun. */
	begun?: string;
	paid?: Paid & { active: boolean; asked: number };
};
const CLOSED =
	"This memory isn't paid for, so it can be read and taken along, but not changed. The person can put that right on the page of their memory.";
/** Some hundred thousand facts, so one person can't fill the disk of all. */
const FULL = 1_000_000_000;
const TOO_MUCH = "This memory is full. It can be read and taken along, but nothing new is kept.";
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
const FOREVER = "9999";

class CloudLog extends Log {
	readonly #shut: () => string | null;
	/** `shut` says why nothing may be written, if so. */
	constructor(sql: Sql, name: string, shut: () => string | null) {
		super(sql, name);
		this.#shut = shut;
	}
	#check() {
		const why = this.#shut();
		if (why) throw new Error(why);
	}
	override async append(events: NewEvent[], unless?: Settles) {
		this.#check();
		return super.append(events, unless);
	}
	protected override ensure(): number {
		const there = this.row();
		if (there) return there.id;
		const id = super.ensure();
		// So a computer that knew an earlier project of this name, or one that was deleted, doesn't count on from there.
		this.sql.run("UPDATE projects SET epoch = ? WHERE id = ?", randomBytes(4).readUInt32BE() + 1, id);
		return id;
	}
	get id() {
		return this.row()?.id ?? null;
	}
	start() {
		this.#check();
		this.sql.transaction(() => this.ensure());
	}

	/** Takes what a computer has and gives what it hasn't. */
	sync({ epoch: theirs, seq, lines, repos, settles }: SyncAsked): News {
		const events = readLines(lines).events.filter(({ t }) => t !== "seen");
		if (events.length) this.#check();
		return this.sql.transaction(() => {
			const project = this.ensure();
			const { epoch } = this.row()!;
			const from = theirs === epoch ? seq : 0;
			// What was sent before without hearing back may have arrived.
			const known = ({ id }: Event) =>
				this.sql.all("SELECT 1 FROM events WHERE project = ? AND id = ?", project, id).length > 0;
			const kept =
				!settles ||
				events.every(known) ||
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
	readonly #open = new Map<number, { log: CloudLog; memory: Memory }>();
	readonly #mcp: McpHttpHandler;

	constructor(state: DurableObjectState, env: Env) {
		super(state, env);
		const sql = sqlOf(state.storage);
		this.#sql = sql;
		this.#make();
		this.#mcp = createMcpHandler(({ authInfo }) => {
			const { agent, origin } = authInfo!.extra as { agent: string; origin: string };
			const link = (project: string, page: string) =>
				`${origin}/?${new URLSearchParams({ project })}#page=${page}`;
			const host = {
				projects: async () => this.projects(),
				open: async (project: string) => this.#memory(project),
				start: async (project: string) => {
					if (this.#memory(project)) throw new Error("There is a project of that name.");
					new CloudLog(sql, nameOf(project), this.#shut).start();
				},
				link,
			};
			return serverOf(chatTools(host, { agent, trust: "agent", role: "product" }), CHAT_INSTRUCTIONS);
		});
	}

	#make() {
		const sql = this.#sql;
		sql.transaction(() => {
			sql.exec("CREATE TABLE IF NOT EXISTS version (version INTEGER NOT NULL) STRICT");
			if (sql.all("SELECT 1 FROM version").length) return;
			sql.exec(SCHEMA);
			sql.exec(PASSES);
			sql.exec("CREATE TABLE about (json TEXT NOT NULL) STRICT; INSERT INTO about VALUES ('{}')");
			sql.run("INSERT INTO version VALUES (1)");
		});
	}
	about(): About {
		return JSON.parse(this.#sql.all<{ json: string }>("SELECT json FROM about")[0]!.json);
	}
	#say(about: About) {
		this.#sql.run("UPDATE about SET json = ?", JSON.stringify(about));
	}
	#isPaid(): boolean {
		const { free, paid } = this.about();
		return free === true || paid?.active === true;
	}
	readonly #shut = () => {
		if (!this.#isPaid()) return CLOSED;
		return this.ctx.storage.sql.databaseSize > FULL ? TOO_MUCH : null;
	};
	/** Asks Stripe now and then whether it is still paid for. */
	async #look() {
		const { free, paid } = this.about();
		// Who stopped may have come back a minute ago.
		if (free || !paid || Date.now() - paid.asked < (paid.active ? DAY : 60_000)) return;
		// When Stripe doesn't answer, nobody is locked out for that.
		const active = await isActive(this.env, paid.subscription).catch(() => paid.active);
		this.#say({ ...this.about(), paid: { ...paid, active, asked: Date.now() } });
	}
	/** Someone signed in here. */
	enter(name: string, free: boolean): string {
		this.#say({ ...this.about(), free });
		return this.pass("browser", name);
	}
	begin(session: string) {
		this.#say({ ...this.about(), begun: session });
	}
	/** Whether this memory may be written to. Finds out about a payment that was begun. */
	async isOpen(): Promise<boolean> {
		const { begun } = this.about();
		const paid = begun ? await paidWith(this.env, begun) : null;
		if (paid) {
			const { begun: _, ...rest } = this.about();
			this.#say({ ...rest, paid: { ...paid, active: true, asked: Date.now() } });
		}
		await this.#look();
		return this.#isPaid();
	}
	/** All of a project, to keep elsewhere: what `crosstie import` reads. */
	async lines(project: string): Promise<string | null> {
		const [row] = this.#sql.all<{ name: string }>("SELECT name FROM projects WHERE name = ?", project);
		if (!row) return null;
		return (await new CloudLog(this.#sql, row.name, this.#shut).lines()).map((line) => `${line}\n`).join("");
	}
	/** Removes the whole memory for good, and every computer that would send its copy again. */
	async erase() {
		const about = this.about();
		this.#open.clear();
		await this.ctx.storage.deleteAll();
		this.#make();
		this.#say(about);
	}

	#memory(project: string): Memory | null {
		const [row] = this.#sql.all<{ id: number; name: string }>(
			"SELECT id, name FROM projects WHERE name = ?",
			project.trim(),
		);
		if (!row) return null;
		let mine = this.#open.get(row.id);
		if (!mine) {
			const log = new CloudLog(this.#sql, row.name, this.#shut);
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
	async sync(asked: SyncAsked): Promise<News> {
		await this.#look();
		return new CloudLog(this.#sql, nameOf(asked.project), this.#shut).sync(asked);
	}
	async mcp(request: Request, agent: string): Promise<Response> {
		await this.#look();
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
			kind === "computer" ? FOREVER : new Date(now.getTime() + (kind === "code" ? CODE : DAYS)).toISOString(),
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
	/** A code works once. */
	computer(code: string, name: string): string | null {
		if (!this.knows("code", code)) return null;
		this.end(code);
		return this.pass("computer", name);
	}
	passes(): Pass[] {
		return this.#sql.all(
			"SELECT id, kind, name, made FROM passes WHERE until > ? AND kind <> 'code' ORDER BY made DESC",
			new Date().toISOString(),
		);
	}
	end(pass: number | string) {
		if (typeof pass === "number") this.#sql.run("DELETE FROM passes WHERE id = ?", pass);
		else this.#sql.run("DELETE FROM passes WHERE hash = ?", hashOf(pass));
	}
}
