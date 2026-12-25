import { DurableObject } from "cloudflare:workers";
import { canonical, type Json } from "../../gate/canonical";
import {
	helloSchema,
	type Keys,
	MAX_MESSAGE,
	open,
	openApproval,
	openSigned,
	seal,
} from "../../gate/envelope";
import { evaluate } from "../../gate/evaluate";
import {
	APPROVAL_TIME,
	type Approval,
	type Challenge,
	CLOCK_SKEW,
	type Plan,
	type ToService,
	type Welcome,
} from "../../gate/messages";
import type { Operation } from "../../gate/operations";
import { type Policy, stricter } from "../../gate/policy";
import { type OperationRecord, SENT_TIME, WAITING_TIME } from "../../gate/records";
import { exportPublic, hashOf, newKeyPair, type Signed, sign, toBase64 } from "../../gate/sign";
import { sendAlert } from "../alerts";
import { background } from "../email";
import { askable, describe } from "./ask";
import {
	approvalOf,
	type Filter,
	hasOutput,
	MIGRATIONS,
	type Pending,
	type Row,
	Store,
	toRecord,
	UNSETTLED,
	withoutOutput,
} from "./store";

export type { Filter } from "./store";

/** An agent's token or a person. The name is shown, and the id finds it again. */
export type Person = { id: string; name: string };
export type Ask = {
	server: { id: string; name: string };
	/** Already checked with `operationSchema`. */
	operation: Operation;
	policy: Policy;
	asker: Person;
};
export type Result = { ok: true; record: OperationRecord } | { ok: false; error: string };
export type Reading = {
	/** Only if this one asked for it. Always set it for an agent. */
	askerId?: string;
	/** Hands over what a look found, which is then deleted here. */
	take?: boolean;
};

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const ALERT_EVERY = MINUTE;
/**
 * How long history is kept, whatever the plan. A plan only decides how much of it shows, so that a payment
 * that fails doesn't destroy any.
 */
const HISTORY_TIME = 365 * DAY;
/** Operations a workspace may have open at once, and one agent alone, so that it can't lock out the others. */
const MAX_OPEN = 100;
const MAX_OPEN_EACH = 25;
const MAX_OPERATION = 1024 * 1024;
/** How long what a look found is kept when nobody fetches it. */
const OUTPUT_TIME = 10 * MINUTE;
/** How long an approved operation may stay without a word from its server. */
const RUN_TIME = 60 * MINUTE;
/** A connector pings every 30 seconds. After this long without one it counts as gone. */
const SILENCE = 90 * 1000;
/** Someone who just approved is watching, so screens hear by then if the server went silent. */
const SILENCE_CHECK = SILENCE + 5000;
/** How long a new connection has to prove which server it is, and how many may be trying at once. */
const PROOF_TIME = 10 * 1000;
const MAX_UNPROVEN = 20;
/** A screen connects again after this, so that its session is checked again. */
const SCREEN_TIME = 60 * MINUTE;
const MAX_SCREENS = 200;
const MAX_WAIT = 25 * 1000;

const CLOSE = {
	again: 4000,
	replaced: 4001,
	gone: 4002,
	refused: 4003,
	clock: 4004,
	tooLong: 1009,
};

type ServerSocket = {
	type: "server";
	id: string;
	publicKey: string;
	challenge: string;
	/** Whether it has proven to be that server. */
	proven: boolean;
	since: number;
};
type ScreenSocket = { type: "screen"; personId: string; since: number };
type Attachment = ServerSocket | ScreenSocket;

const attachmentOf = (socket: WebSocket) => socket.deserializeAttachment() as Attachment;
const close = (socket: WebSocket, code: number, reason: string) => {
	try {
		socket.close(code, reason);
	} catch {
		// It was closed already.
	}
};
/** Names are other people's words, so nothing in them may move or hide the rest. */
const oneLine = (text: string) => text.replace(/[\p{C}\p{Z}]+/gu, " ").slice(0, 200);
const randomText = () => toBase64(crypto.getRandomValues(new Uint8Array(32)));

/** The addresses that the Worker's routes use to open a connection. They check who it is for first. */
export const serverSocket = (server: { id: string; publicKey: string }) =>
	socketRequest("server", { id: server.id, publicKey: server.publicKey });
export const screenSocket = (personId: string) => socketRequest("screen", { id: personId });
const socketRequest = (type: Attachment["type"], values: Record<string, string>) =>
	new Request(`https://gate/${type}?${new URLSearchParams(values)}`, {
		headers: { upgrade: "websocket" },
	});

/**
 * One per workspace, named by its id: the queue of operations, the live connections of its servers and of
 * open screens, and the workspace's signing key. Who may ask for what is checked before anything gets here.
 */
export class Gate extends DurableObject<Env> {
	/** Tests replace this to set the time. */
	clock = () => Date.now();

	private store: Store;
	private alertedAt = 0;
	private keys: Promise<Keys> | null = null;
	/** Work that must happen in order, by name: what comes from one server, and what goes to it. */
	private turns = new Map<string, Promise<unknown>>();
	private watchers = new Map<string, Set<() => void>>();

	constructor(state: DurableObjectState, env: Env) {
		super(state, env);
		this.store = new Store(state.storage.sql);
		state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
		state.blockConcurrencyWhile(async () => {
			const done = (await state.storage.get<number>("migrations")) ?? 0;
			for (const migration of MIGRATIONS.slice(done)) state.storage.sql.exec(migration);
			if (done < MIGRATIONS.length) await state.storage.put("migrations", MIGRATIONS.length);
		});
	}

	/** Stores it and sends it to the server. Answers at once: `wait` gives the result. */
	async ask({ server, operation, policy, asker }: Ask): Promise<Result> {
		if (JSON.stringify(operation).length > MAX_OPERATION) {
			return { ok: false, error: "That is too much for one operation" };
		}
		// An undo is a person's, and there is at most one for each change. It always has room.
		if (operation.kind !== "undo") {
			const open = this.store.countUnsettled(asker.id);
			const full = open.all >= MAX_OPEN ? MAX_OPEN : open.own >= MAX_OPEN_EACH && MAX_OPEN_EACH;
			if (full) {
				const whose = full === MAX_OPEN ? "" : " of yours";
				return {
					ok: false,
					error: `${full} operations${whose} are open already. Wait until some are decided`,
				};
			}
		}
		let summary = describe(operation);
		if (operation.kind === "undo") {
			const problem = this.cantUndo(operation.operationId, server.id);
			if (problem) return { ok: false, error: problem };
			summary = `Undo: ${this.store.get(operation.operationId)?.summary}`;
		}
		const now = this.clock();
		const id = crypto.randomUUID();
		this.store.insert({ id, server, asker, operation, policy, summary, now });
		await this.wakeBy(now + SENT_TIME);
		this.changed(id);
		await this.sendPending(id);
		return this.result(id);
	}

	private cantUndo(id: string, serverId: string) {
		const row = this.store.get(id);
		if (row?.server_id !== serverId) return "That operation isn't known";
		if (row.undone_by) return "That was undone already";
		if (!row.undoable) return "That can't be undone";
		return this.store.openUndoOf(id) ? "Undoing that was asked for already" : null;
	}

	/**
	 * The operation once it is no longer just sent or approved, or as it is after `ms`, at most 25 seconds.
	 * With `settled` it also waits for a person to decide.
	 */
	async wait(
		id: string,
		ms: number,
		{ settled = false, ...reading }: Reading & { settled?: boolean } = {},
	): Promise<OperationRecord | null> {
		let late = false;
		let wake = () => {};
		const timer = setTimeout(
			() => {
				late = true;
				wake();
			},
			Math.min(Math.max(ms, 0), MAX_WAIT),
		);
		const watchers = this.watchers.get(id) ?? new Set();
		this.watchers.set(id, watchers);
		const watcher = () => wake();
		watchers.add(watcher);
		try {
			while (!late) {
				const row = this.store.get(id);
				if (!row || (reading.askerId && row.asker_id !== reading.askerId)) return null;
				if (!UNSETTLED.includes(row.state) || (row.state === "waiting" && !settled)) break;
				await new Promise<void>((resolve) => {
					wake = resolve;
				});
			}
			return this.get(id, reading);
		} finally {
			clearTimeout(timer);
			watchers.delete(watcher);
			if (!watchers.size && this.watchers.get(id) === watchers) this.watchers.delete(id);
		}
	}

	async get(id: string, { askerId, take }: Reading = {}): Promise<OperationRecord | null> {
		const row = this.store.get(id);
		if (!row || (askerId && row.asker_id !== askerId)) return null;
		const record = toRecord(row);
		if (take && hasOutput(record.answer)) {
			this.store.update(row, { answer: withoutOutput(record.answer) });
		}
		return record;
	}

	/** Newest first, without plans and what looks found: `get` has those. */
	async list(filter: Filter = {}): Promise<OperationRecord[]> {
		return this.store.list(filter).map((row) => toRecord(row, true));
	}

	/** Passes a phone's approval to the server, which checks it for itself. */
	async approve(
		id: string,
		approval: Signed<Approval>,
		{ publicKey, person }: { publicKey: string; person: Person },
	): Promise<Result> {
		const refuse = (error: string) => ({ ok: false, error }) as const;
		const before = this.store.get(id);
		if (!before) return refuse("That operation isn't known");
		if (before.state !== "waiting" || !before.plan_hash) return refuse(notWaiting(before));
		const plan: Plan | null = before.plan && JSON.parse(before.plan);
		if (plan?.decision.critical) {
			return refuse(commandFor(id));
		}
		const opened = await openApproval(approval, {
			publicKey,
			serverId: before.server_id,
			operationId: id,
			planHash: before.plan_hash,
			now: this.clock(),
		});
		if (!opened.ok) {
			const age = this.clock() - approval.body.issuedAt;
			// It is signed the moment someone presses the button, so either is most likely the device's clock.
			if (age < -CLOCK_SKEW || age > APPROVAL_TIME) {
				return refuse(
					"This device's clock is wrong, or that was pressed long ago. Set the clock and approve again",
				);
			}
			return refuse(`That approval can't be used. ${opened.reason}`);
		}
		const problem = await this.forbidden(before, plan);
		if (problem) return refuse(problem);
		// An approval lasts minutes, so it can't wait for a server to come back.
		if (!this.socketOf(before.server_id)) {
			return refuse("The server is offline. Approve once it is back");
		}
		// Something else may have happened while the signature was checked.
		const row = this.store.get(id);
		if (row?.state !== "waiting" || row.plan_hash !== before.plan_hash) {
			return refuse(row ? notWaiting(row) : "That operation isn't known");
		}
		const now = this.clock();
		this.store.update(row, {
			state: "approved",
			approval: JSON.stringify(approval),
			decided_by: person.name,
			decided_by_id: person.id,
			pending: "approved",
			updated_at: now,
		});
		await this.wakeBy(now + SILENCE_CHECK);
		this.changed(id);
		await this.sendPending(id);
		return this.result(id);
	}

	/** What the service's rules say now, in case they became stricter since it was asked. */
	private async forbidden(row: Row, plan: Plan | null) {
		const known = await askable(this.env.DB, this.ctx.id.name ?? "", row.server_id);
		if (!known) return "That server is gone";
		const facts = { now: this.clock(), rows: plan?.rows ?? null };
		// An undo is judged as the change it takes back, too, as the connector does.
		const original = row.undoes && this.store.get(row.undoes);
		const { outcome, critical, reason } = [row, ...(original ? [original] : [])]
			.map(({ operation }) => evaluate(known.policy, JSON.parse(operation), facts))
			.reduce(stricter);
		if (outcome === "never") return `The rules don't allow this any more. ${reason}`;
		return outcome === "approve" && critical ? commandFor(row.id) : null;
	}

	/** Says no to what waits, or takes back what the server hasn't answered yet. */
	async deny(id: string, person: Person): Promise<Result> {
		const row = this.store.get(id);
		if (!row) return { ok: false, error: "That operation isn't known" };
		if (row.state !== "waiting" && row.state !== "sent") {
			return { ok: false, error: notWaiting(row) };
		}
		await this.end(row, "denied", person);
		return this.result(id);
	}

	/** For a token that was revoked: what it asked for and nobody approved yet is denied. */
	async dropAsker(askerId: string): Promise<void> {
		for (const row of this.store.open()) {
			if (row.asker_id !== askerId || (row.state !== "sent" && row.state !== "waiting")) continue;
			await this.end(row, "denied", null);
		}
	}

	/** Settles it without the server, which is told to forget it. */
	private async end(row: Row, state: "denied" | "expired", person: Person | null) {
		this.store.update(row, {
			state,
			decided_by: person?.name ?? null,
			decided_by_id: person?.id ?? null,
			pending: "denied",
			updated_at: this.clock(),
		});
		this.changed(row.id);
		await this.sendPending(row.id);
	}

	/** Which servers are connected now. */
	async online(): Promise<string[]> {
		const ids = this.ctx
			.getWebSockets("server")
			.filter((socket) => this.isLive(socket))
			.map((socket) => (attachmentOf(socket) as ServerSocket).id);
		return [...new Set(ids)];
	}

	/** The workspace's public key, made on first use. A server keeps it from its enrollment on. */
	async publicKey(): Promise<string> {
		return (await this.ownKeys()).publicKey;
	}

	private ownKeys() {
		this.keys ??= this.loadKeys().catch((error) => {
			this.keys = null;
			throw error;
		});
		return this.keys;
	}

	/** The private half is stored here and nowhere else, and no method returns it. */
	private async loadKeys(): Promise<Keys> {
		const algorithm = { name: "ECDSA", namedCurve: "P-256" };
		let saved = await this.ctx.storage.get<{ publicKey: string; privateKey: JsonWebKey }>("keys");
		if (!saved) {
			const pair = await newKeyPair(true);
			saved = {
				publicKey: await exportPublic(pair.publicKey),
				privateKey: (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey,
			};
			await this.ctx.storage.put("keys", saved);
		}
		return {
			publicKey: saved.publicKey,
			privateKey: await crypto.subtle.importKey("jwk", saved.privateKey, algorithm, false, [
				"sign",
			]),
		};
	}

	/** Disconnects a server and forgets everything about it. */
	async dropServer(serverId: string): Promise<void> {
		for (const socket of this.ctx.getWebSockets(`server:${serverId}`)) {
			this.retire(socket, CLOSE.gone, "This server was removed");
		}
		this.store.deleteServer(serverId);
		await this.tellOnline();
	}

	/** Closes the screens of someone who left the workspace or was signed out. */
	async dropPerson(personId: string): Promise<void> {
		for (const socket of this.ctx.getWebSockets(`screen:${personId}`)) {
			close(socket, CLOSE.again, "Connect again");
		}
	}

	/** Takes a deleted person's name out of the history. */
	async forgetPerson(personId: string): Promise<void> {
		await this.dropPerson(personId);
		this.store.forgetName(personId);
	}

	/** For a deleted workspace: closes every connection and erases everything here. */
	async erase(): Promise<void> {
		for (const socket of this.ctx.getWebSockets()) {
			this.retire(socket, CLOSE.gone, "This workspace was deleted");
		}
		this.keys = null;
		await this.ctx.storage.deleteAlarm();
		await this.ctx.storage.deleteAll();
	}

	// Connections

	/** Only for `serverSocket` and `screenSocket`. */
	override async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const id = url.searchParams.get("id") ?? "";
		const { 0: client, 1: socket } = new WebSocketPair();
		const since = this.clock();
		if (url.pathname === "/screen") {
			if (this.ctx.getWebSockets("screen").length >= MAX_SCREENS) {
				return Response.json({ error: "Too many screens are open" }, { status: 429 });
			}
			this.ctx.acceptWebSocket(socket, ["screen", `screen:${id}`]);
			socket.serializeAttachment({ type: "screen", personId: id, since } satisfies Attachment);
			socket.send(JSON.stringify({ online: await this.online() }));
			return new Response(null, { status: 101, webSocket: client });
		}
		// Anyone can knock. Until one proves which server it is, it can't disturb the one that did.
		const unproven = this.ctx.getWebSockets(`server:${id}`).filter((other) => {
			const { proven, since: started } = attachmentOf(other) as ServerSocket;
			if (!proven && started <= since - PROOF_TIME) {
				close(other, CLOSE.refused, "It took too long to say who it is");
				return false;
			}
			return !proven && other.readyState === WebSocket.OPEN;
		});
		// The oldest goes, not this one: it may be the real one, which needs only a moment.
		unproven.sort((a, b) => attachmentOf(a).since - attachmentOf(b).since);
		for (const other of unproven.slice(0, Math.max(0, unproven.length + 1 - MAX_UNPROVEN))) {
			close(other, CLOSE.refused, "Too many connections at once");
		}
		const challenge = randomText();
		const publicKey = url.searchParams.get("publicKey") ?? "";
		this.ctx.acceptWebSocket(socket, ["server", `server:${id}`]);
		socket.serializeAttachment({
			type: "server",
			id,
			publicKey,
			challenge,
			proven: false,
			since,
		} satisfies Attachment);
		socket.send(JSON.stringify({ type: "challenge", challenge } satisfies Challenge));
		setTimeout(() => {
			const now = attachmentOf(socket) as ServerSocket;
			if (!now.proven) close(socket, CLOSE.refused, "It took too long to say who it is");
		}, PROOF_TIME);
		return new Response(null, { status: 101, webSocket: client });
	}

	override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
		const from = attachmentOf(socket);
		// Screens only listen.
		if (from.type === "screen") return;
		if (typeof message !== "string" || message.length > MAX_MESSAGE) {
			return close(socket, CLOSE.tooLong, "That message is too long");
		}
		await this.inTurn(`from:${from.id}`, async () => {
			// Read again: the messages before this one may have changed it.
			const server = attachmentOf(socket) as ServerSocket;
			if (socket.readyState !== WebSocket.OPEN) return;
			if (server.proven) await this.receive(server, message);
			else await this.greet(socket, server, message);
		});
	}

	override async webSocketClose(socket: WebSocket) {
		await this.left(socket);
	}
	override async webSocketError(socket: WebSocket) {
		await this.left(socket);
	}

	private async left(socket: WebSocket) {
		const from = attachmentOf(socket);
		close(socket, 1000, "");
		if (from.type !== "server" || !from.proven) return;
		socket.serializeAttachment({ ...from, proven: false });
		await this.tellOnline();
		await this.saveServer(from.id);
	}

	/** Checks that it holds the server's key, proves that this is the service, and sends what waited. */
	private async greet(socket: WebSocket, server: ServerSocket, message: string) {
		const hello = await openSigned("hello", helloSchema, message, server.publicKey);
		if (
			!hello.ok ||
			hello.body.serverId !== server.id ||
			hello.body.challenge !== server.challenge
		) {
			return close(socket, CLOSE.refused, "That isn't this server's key");
		}
		// It would look connected, and then every message would be refused as too old or too new.
		const off = Math.round((hello.body.now - this.clock()) / 1000);
		if (Math.abs(off) * 1000 > CLOCK_SKEW) {
			const how = `${Math.abs(off)} s ${off > 0 ? "ahead" : "behind"}`;
			return close(
				socket,
				CLOSE.clock,
				`This server's clock is ${how}. Set it, for example with NTP`,
			);
		}
		const keys = await this.ownKeys();
		// Continues above what the server has seen, or it would refuse everything as old.
		this.store.raise(server.id, { sent: hello.body.lastSeq });
		const welcome: Welcome = {
			v: 1,
			serverId: server.id,
			challenge: hello.body.ownChallenge,
			lastSeq: this.store.sequences(server.id).seen,
		};
		const signed = JSON.stringify(await sign("to-server", welcome, keys));
		if (socket.readyState !== WebSocket.OPEN) return;
		for (const other of this.ctx.getWebSockets(`server:${server.id}`)) {
			if (other !== socket && (attachmentOf(other) as ServerSocket).proven) {
				this.retire(other, CLOSE.replaced, "This server connected again");
			}
		}
		socket.serializeAttachment({ ...server, proven: true, since: this.clock() });
		socket.send(signed);
		await this.tellOnline();
		await this.expire();
		const pending = this.store.pendingFor(server.id);
		// The rules may have changed since it was asked.
		const known =
			pending.length > 0 && (await askable(this.env.DB, this.ctx.id.name ?? "", server.id));
		for (const row of pending) await this.sendPending(row.id, known ? known.policy : undefined);
		await this.saveServer(server.id);
	}

	/** Closes a connection that no longer counts, so that its end isn't taken for the server's. */
	private retire(socket: WebSocket, code: number, reason: string) {
		const from = attachmentOf(socket);
		if (from.type === "server") socket.serializeAttachment({ ...from, proven: false });
		close(socket, code, reason);
	}

	private isLive(socket: WebSocket) {
		const from = attachmentOf(socket);
		if (from.type !== "server" || !from.proven || socket.readyState !== WebSocket.OPEN) {
			return false;
		}
		const ping = this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0;
		return Math.max(ping, from.since) > this.clock() - SILENCE;
	}
	private socketOf = (serverId: string) =>
		this.ctx.getWebSockets(`server:${serverId}`).find((socket) => this.isLive(socket));

	private inTurn<T>(name: string, work: () => Promise<T>): Promise<T> {
		const mine = (this.turns.get(name) ?? Promise.resolve()).then(work, work);
		const settled = mine.catch(() => {});
		this.turns.set(name, settled);
		settled.then(() => {
			if (this.turns.get(name) === settled) this.turns.delete(name);
		});
		return mine;
	}

	/** Signs and sends in order. A message that gets lost is sent again after reconnecting. */
	private send(serverId: string, content: Parameters<typeof seal<"to-server">>[1]) {
		return this.inTurn(`to:${serverId}`, async () => {
			const socket = this.socketOf(serverId);
			if (!socket) return;
			const keys = await this.ownKeys();
			const seq = this.store.sequences(serverId).sent + 1;
			this.store.raise(serverId, { sent: seq });
			const message = await seal("to-server", content, {
				serverId,
				seq,
				now: this.clock(),
				keys,
			});
			try {
				socket.send(message);
			} catch {
				// It closed meanwhile.
			}
		});
	}

	private async sendPending(id: string, policy?: Policy) {
		const row = this.store.get(id);
		if (!row?.pending) return;
		const content = messageFor(row, row.pending, policy);
		if (content) await this.send(row.server_id, content);
	}

	private async receive(server: ServerSocket, text: string) {
		const opened = await open("to-service", text, {
			publicKey: server.publicKey,
			serverId: server.id,
			now: this.clock(),
			// Every message has its own number, so a higher one is also a new id.
			seen: ({ seq }) => {
				if (seq <= this.store.sequences(server.id).seen) return false;
				this.store.raise(server.id, { seen: seq });
				return true;
			},
		});
		if (!opened.ok) {
			console.warn("Refused a message from a server.", opened.reason);
			return;
		}
		const message = opened.body;
		if (message.type === "about") {
			await this.saveServer(server.id, JSON.stringify(message.about));
			// Screens asked for the servers when it connected, which was before this was known.
			await this.tellOnline();
			return;
		}
		await this.answered(server.id, message);
		await this.send(server.id, { type: "received", answerTo: message.answerId });
	}

	/** To people's phones, at most one a minute while other changes wait too: they see those on the way. */
	private alert(row: Row, summary: string) {
		const now = this.clock();
		if (now < this.alertedAt + ALERT_EVERY && this.store.countWaiting() > 1) return;
		this.alertedAt = now;
		const workspaceId = this.ctx.id.name ?? "";
		background(
			sendAlert(this.env.DB, workspaceId, {
				title: oneLine(`${row.server_name}: a change waits for you`),
				text: oneLine(`${row.asked_by} asks: ${summary}`),
				path: `/w/${workspaceId}/approvals/${row.id}`,
			}),
		);
	}

	/** Stores an answer, unless it was stored before or makes no sense. */
	private async answered(
		serverId: string,
		{ operationId, answerId, answer }: Extract<ToService, { type: "answer" }>,
	) {
		const plan = "plan" in answer ? answer.plan : null;
		const planHash = plan && (await hashOf(plan as unknown as Json));
		const row = this.store.get(operationId);
		// One server can't answer for another. After its last word nothing changes any more.
		if (row?.server_id !== serverId || row.answer_id) return;
		const now = this.clock();
		const final = { answer_id: answerId, policy: null, pending: null, updated_at: now };

		const fits =
			!plan ||
			(plan.operationId === operationId &&
				plan.serverId === serverId &&
				(answer.state !== "waiting" || answer.planHash === planHash) &&
				(row.cleared === 1 ||
					canonical(plan.operation as Json) === canonical(JSON.parse(row.operation))));

		if (answer.state === "waiting") {
			if (row.state !== "sent") return;
			if (!fits) {
				this.store.update(row, {
					state: "failed",
					answer: JSON.stringify({
						state: "failed",
						message: "The server's plan isn't for what was asked, so nothing was done",
					}),
					pending: "denied",
					updated_at: now,
				});
				this.changed(operationId);
				await this.sendPending(operationId);
				return;
			}
			this.store.update(row, {
				state: "waiting",
				summary: answer.plan.summary.slice(0, 500),
				plan: JSON.stringify(plan),
				plan_hash: planHash,
				policy: null,
				pending: null,
				updated_at: now,
			});
			await this.wakeBy(row.created_at + WAITING_TIME);
			this.alert(row, answer.plan.summary);
		} else if (answer.state === "refused") {
			// What a person or the clock ended stays that way. The server only says that it knows.
			this.store.update(
				row,
				UNSETTLED.includes(row.state)
					? { ...final, state: "refused", answer: JSON.stringify(answer) }
					: { pending: null, answer_id: answerId },
			);
		} else if (answer.state === "failed") {
			this.store.update(row, { ...final, state: "failed", answer: JSON.stringify(answer) });
		} else {
			// It ran, whatever was thought of it here, and the history must say so.
			const own: Plan | null = row.plan && JSON.parse(row.plan);
			const shown = own ?? (fits ? plan : null);
			this.store.update(row, {
				...final,
				state: "done",
				answer: JSON.stringify({ ...answer, plan: null }),
				summary: shown?.summary.slice(0, 500) ?? row.summary,
				plan: shown && !row.cleared ? JSON.stringify(shown) : null,
				plan_hash: row.plan_hash ?? (fits ? planHash : null),
				undoable: answer.undoable ? 1 : 0,
				decided_by: row.state === "waiting" && own ? "A command on the server" : row.decided_by,
			});
			if (row.undoes) {
				const original = this.store.get(row.undoes);
				if (original) {
					this.store.update(original, { undone_by: row.id, undoable: 0, updated_at: now });
					this.changed(original.id);
				}
			}
			if (hasOutput(answer)) await this.wakeBy(now + OUTPUT_TIME);
		}
		this.changed(operationId);
	}

	/** Wakes those who wait for it, and tells every open screen. */
	private changed(id: string) {
		for (const watcher of [...(this.watchers.get(id) ?? [])]) watcher();
		const row = this.store.get(id);
		if (row) this.tell({ operation: toRecord(row, true) });
	}
	private tellOnline = async () => this.tell({ online: await this.online() });
	private tell(message: { operation: OperationRecord } | { online: string[] }) {
		const text = JSON.stringify(message);
		for (const socket of this.ctx.getWebSockets("screen")) {
			if (attachmentOf(socket).since <= this.clock() - SCREEN_TIME) {
				close(socket, CLOSE.again, "Connect again");
				continue;
			}
			try {
				socket.send(text);
			} catch {
				// It closed meanwhile.
			}
		}
	}

	private result(id: string): Result {
		const row = this.store.get(id);
		return row
			? { ok: true, record: toRecord(row) }
			: { ok: false, error: "That operation isn't known" };
	}

	/** Keeps when a server was last here, and what it says about itself, for the list of servers. */
	private async saveServer(serverId: string, about: string | null = null) {
		const workspaceId = this.ctx.id.name;
		if (!workspaceId) return;
		try {
			await this.env.DB.prepare(
				`UPDATE servers SET last_seen_at = ?1, about = coalesce(?2, about)
				 WHERE id = ?3 AND workspace_id = ?4 AND (?2 IS NULL OR about IS NOT ?2)`,
			)
				.bind(this.clock(), about, serverId, workspaceId)
				.run();
		} catch (error) {
			// The next connection writes it again.
			console.error("Couldn't save when a server was seen.", error);
		}
	}

	// Time

	private async wakeBy(time: number) {
		const at = Math.max(time, Date.now() + 1000);
		const set = await this.ctx.storage.getAlarm();
		if (set === null || set > at) await this.ctx.storage.setAlarm(at);
	}

	override async alarm() {
		await this.expire();
		await this.tellOnline();
		const now = this.clock();
		this.store.clearContents(now);
		this.store.deleteBefore(now - HISTORY_TIME);
		const oldest = this.store.oldest(false);
		if (oldest !== null) await this.wakeBy(Math.min(this.nextDue(), oldest + HISTORY_TIME + DAY));
	}

	/** Ends what took too long. Also before anything is sent again, so nothing old goes out. */
	private async expire() {
		const now = this.clock();
		for (const row of this.store.open()) {
			const due = dueAt(row);
			if (due === null || due > now) continue;
			if (row.state === "sent" || row.state === "waiting") await this.end(row, "expired", null);
			else if (row.state === "approved") {
				this.store.update(row, {
					state: "failed",
					answer: JSON.stringify({
						state: "failed",
						message:
							"The server never said what happened. It may have been done: look before trying again",
					}),
					pending: null,
					updated_at: now,
				});
				this.changed(row.id);
			} else {
				const answer = row.answer && JSON.parse(row.answer);
				this.store.update(row, {
					pending: null,
					answer: hasOutput(answer) ? withoutOutput(answer) : row.answer,
				});
			}
		}
	}

	private nextDue() {
		const now = this.clock();
		const times = this.store.open().map((row) => {
			const check = row.updated_at + SILENCE_CHECK;
			if (row.state === "approved" && check > now) return check;
			return dueAt(row) ?? Number.POSITIVE_INFINITY;
		});
		const full = this.store.oldest(true);
		// What is still open at a day old is asked about again when its own time comes.
		if (full !== null) times.push(Math.max(full + WAITING_TIME, now + 10 * MINUTE));
		return Math.min(...times);
	}
}

/** When something must happen to an open operation. */
function dueAt(row: Row) {
	if (row.state === "sent") return row.created_at + SENT_TIME;
	if (row.state === "waiting") return row.created_at + WAITING_TIME;
	if (row.state === "approved") return row.updated_at + RUN_TIME;
	if (row.pending) return row.updated_at + WAITING_TIME;
	return row.open ? row.updated_at + OUTPUT_TIME : null;
}

const commandFor = (id: string) =>
	`This one takes a command on the server itself: airlock approve ${id}`;

const ENDED: Partial<Record<OperationRecord["state"], string>> = {
	sent: "The server hasn't answered yet",
	approved: "It was approved already",
	done: "It was done already",
	denied: "It was denied already",
	expired: "It waited too long. Ask for it again",
};
const notWaiting = (row: Row) => ENDED[row.state] ?? "It isn't waiting any more";

function messageFor(
	row: Row,
	pending: Pending,
	policy: Policy = row.policy ? JSON.parse(row.policy) : { version: 1, rules: [] },
): Parameters<typeof seal<"to-server">>[1] | null {
	if (pending === "denied") return { type: "denied", operationId: row.id };
	if (pending === "approved") {
		const approval = approvalOf(row);
		return approval && { type: "approved", operationId: row.id, approval };
	}
	return {
		type: "ask",
		operationId: row.id,
		operation: JSON.parse(row.operation),
		policy,
		askedBy: row.asked_by.slice(0, 200),
	};
}
