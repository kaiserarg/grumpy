import { DurableObject, exports } from "cloudflare:workers";
import {
	act,
	canSendLive,
	createRoom,
	disconnect,
	host,
	inMatch,
	join,
	nextAt,
	person,
	seated,
	tick,
} from "../game/room.ts";
import type { RoomState } from "../game/room.ts";
import { settings } from "../game/settings.ts";
import type { Action, Env as GameEnv, Id } from "../game/types.ts";
import { view } from "../game/view.ts";
import { closeCodes, ping, pong } from "../protocol.ts";
import type { ClientMessage, PublicRoom, ServerMessage } from "../protocol.ts";

const MAX_MESSAGE = 100_000;
/** Background tabs may only ping once a minute, so be patient. */
const SILENT = 90_000;
/** The alarm is a safety net behind the more exact timer. */
const ALARM_SLACK = 2000;
/** Longest pause between timers that find nothing to do. */
const IDLE_PAUSE = 5000;

interface Attachment {
	id: Id | null;
	at: number;
}

const random = (): number => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;

/** One game room. It decides everything, and browsers only show what it sends. */
export class Room extends DurableObject<Env> {
	private state: RoomState | null;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private listed = "";
	/** What storage holds. Every write counts towards Cloudflare's daily limit. */
	private saved = "";
	private alarmAt: number | null = null;
	/** Timers in a row that changed nothing. */
	private idle = 0;
	/** The latest time a timer or alarm was set for. Cloudflare's clock can lag behind it. */
	private reached = 0;
	private budgets = new WeakMap<WebSocket, { left: number; at: number }>();
	private lastLive = new Map<Id, number>();

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.state = ctx.storage.kv.get<RoomState>("room") ?? null;
		this.saved = JSON.stringify(this.state);
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(ping, pong));
		if (this.state) {
			this.pickUp(this.state);
		}
	}

	/**
	 * On Cloudflare the clock stands still until something arrives from outside,
	 * so a timer or alarm going off counts as proof that its time has come.
	 */
	private clock(): number {
		return Math.max(Date.now(), this.reached);
	}

	private now(): GameEnv {
		return { now: this.clock(), random };
	}

	/** Opens the room, private until its host says otherwise. False when the code is taken. */
	create(code: string): boolean {
		if (this.state) {
			return false;
		}
		this.state = createRoom(this.now(), {
			code,
			visibility: "private",
			speed: Number(this.env.SPEED) || 1,
		});
		this.save();
		this.schedule();
		return true;
	}

	exists(): boolean {
		return this.state !== null;
	}

	override async fetch(request: Request): Promise<Response> {
		if (request.headers.get("Upgrade") !== "websocket") {
			return new Response("Expected a WebSocket", { status: 426 });
		}
		const { 0: client, 1: server } = new WebSocketPair();
		if (!this.state) {
			// Browsers can't read an HTTP error on a WebSocket, so accept and explain.
			server.accept();
			server.close(closeCodes.noRoom, "No such room");
			return new Response(null, { status: 101, webSocket: client });
		}
		this.ctx.acceptWebSocket(server);
		server.serializeAttachment({ id: null, at: Date.now() } satisfies Attachment);
		return new Response(null, { status: 101, webSocket: client });
	}

	override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
		if (typeof raw !== "string" || raw.length > MAX_MESSAGE || !this.withinBudget(ws)) {
			ws.close(closeCodes.tooFast, "Too much");
			return;
		}
		const message = parse(raw);
		if (!message || !this.state) {
			return;
		}
		const { id } = ws.deserializeAttachment() as Attachment;
		if (message.t === "join") {
			if (id === null) {
				this.change(() => this.joined(ws, message));
			}
			return;
		}
		if (id === null) {
			return;
		}
		if (message.t === "live") {
			this.passOn(id, message.x, message.y);
			return;
		}
		this.change((s, env) => {
			const error = act(s, env, id, message.a);
			if (error) {
				this.send(ws, { t: "error", about: message.a.do, text: error });
			}
			if (message.a.do === "leave") {
				ws.close(closeCodes.left, "Left");
			}
		});
	}

	override async webSocketClose(ws: WebSocket): Promise<void> {
		this.gone(ws);
	}

	override async webSocketError(ws: WebSocket): Promise<void> {
		this.gone(ws);
	}

	override async alarm(info?: AlarmInvocationInfo): Promise<void> {
		this.alarmAt = null;
		this.reached = Math.max(this.reached, info?.scheduledTime ?? 0);
		if (!this.state) {
			return;
		}
		const empty = this.ctx.storage.kv.get<number>("emptySince");
		if (
			empty !== undefined &&
			this.sockets().length === 0 &&
			Date.now() >= empty + this.keepFor()
		) {
			await this.erase();
			return;
		}
		this.change(() => {}, false);
	}

	// ---------- Inside ----------

	/**
	 * Carries on after waking or restarting. A deploy or crash cuts every
	 * connection without a goodbye, so give those people time to come back.
	 */
	private pickUp(s: RoomState): void {
		const here = new Set(this.sockets().map((x) => x.id));
		for (const p of s.people) {
			if (p.connected && !p.bot && !here.has(p.id)) {
				Object.assign(p, { connected: false, leftAt: Date.now() });
			}
		}
		this.schedule();
	}

	private keepFor(): number {
		return settings.room.keepHours * 60 * 60 * 1000;
	}

	/** Everything typed and drawn goes with it. */
	private async erase(): Promise<void> {
		if (this.state?.visibility === "public") {
			await exports.Directory.getByName("public").remove(this.state.code);
		}
		this.state = null;
		if (this.timer) {
			clearTimeout(this.timer);
		}
		this.saved = "";
		this.alarmAt = null;
		await this.ctx.storage.deleteAlarm();
		await this.ctx.storage.deleteAll();
	}

	private sockets(): Array<{ ws: WebSocket; id: Id | null; at: number }> {
		return this.ctx
			.getWebSockets()
			.filter((ws) => ws.readyState === WebSocket.OPEN)
			.map((ws) => ({ ws, ...(ws.deserializeAttachment() as Attachment) }));
	}

	private send(ws: WebSocket, message: ServerMessage): void {
		try {
			ws.send(JSON.stringify(message));
		} catch {
			// It closed a moment ago. webSocketClose deals with it.
		}
	}

	/** Runs a change. If it did anything, saves and tells everyone. Then sets the next timer. */
	private change(work: (s: RoomState, env: GameEnv) => void, always = true): void {
		if (!this.state) {
			return;
		}
		let changed: boolean;
		try {
			this.dropSilent();
			work(this.state, this.now());
			tick(this.state, this.now());
			changed = this.save();
		} catch (error) {
			console.error(
				JSON.stringify({
					message: "room change failed",
					phase: this.state.phase.name,
					error: error instanceof Error ? (error.stack ?? error.message) : String(error),
				}),
			);
			// Go back to the last good state rather than carry on half-changed.
			this.state = this.ctx.storage.kv.get<RoomState>("room") ?? this.state;
			this.schedule(1000);
			return;
		}
		this.idle = changed || always ? 0 : this.idle + 1;
		if (changed || always) {
			this.tellEveryone();
		}
		this.schedule();
		this.list();
	}

	/** False when there was nothing new to save. */
	private save(): boolean {
		const text = JSON.stringify(this.state);
		if (text === this.saved) {
			return false;
		}
		this.ctx.storage.kv.put("room", this.state);
		this.saved = text;
		return true;
	}

	/**
	 * An alarm that's already due sooner can stay. It finds nothing to do and
	 * sets the next one, which takes fewer writes than moving it every time.
	 */
	private setAlarm(at: number): void {
		if (this.alarmAt !== null && this.alarmAt > this.clock() && this.alarmAt <= at) {
			return;
		}
		this.alarmAt = at;
		void this.ctx.storage.setAlarm(at);
	}

	private tellEveryone(): void {
		const s = this.state!;
		for (const { ws, id } of this.sockets()) {
			if (id === null) {
				continue;
			}
			const p = person(s, id);
			if (!p || p.doorman === "removed") {
				ws.close(closeCodes.removed, "Removed");
			} else {
				this.send(ws, { t: "view", v: view(s, this.now(), id) });
			}
		}
	}

	private joined(ws: WebSocket, m: Extract<ClientMessage, { t: "join" }>): void {
		const s = this.state!;
		const result = join(s, this.now(), {
			key: m.key,
			name: m.name,
			look: m.look,
			newKey: crypto.randomUUID(),
		});
		if (!result.ok) {
			this.send(ws, { t: "error", about: "join", text: result.error });
			return;
		}
		for (const old of this.sockets()) {
			if (old.id === result.id && old.ws !== ws) {
				old.ws.serializeAttachment({ id: null, at: 0 } satisfies Attachment);
				old.ws.close(closeCodes.elsewhere, "Opened in another tab");
			}
		}
		ws.serializeAttachment({ id: result.id, at: Date.now() } satisfies Attachment);
		this.send(ws, { t: "joined", id: result.id, key: result.key });
		if (this.ctx.storage.kv.get("emptySince") !== undefined) {
			this.ctx.storage.kv.delete("emptySince");
		}
	}

	private gone(ws: WebSocket): void {
		const { id } = (ws.deserializeAttachment() as Attachment | null) ?? { id: null };
		if (id === null) {
			return;
		}
		ws.serializeAttachment({ id: null, at: 0 } satisfies Attachment);
		if (this.sockets().some((other) => other.id === id)) {
			return;
		}
		this.change((s, env) => disconnect(s, env, id));
	}

	/** Finds connections that died without saying so. */
	private dropSilent(): void {
		const s = this.state!;
		if (!inMatch(s)) {
			return;
		}
		for (const { ws, id, at } of this.sockets()) {
			if (id === null) {
				continue;
			}
			const heard = Math.max(at, this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0);
			if (Date.now() - heard < SILENT) {
				continue;
			}
			ws.serializeAttachment({ id: null, at: 0 } satisfies Attachment);
			ws.close(1001, "No answer");
			disconnect(s, this.now(), id);
		}
	}

	private schedule(retryIn?: number): void {
		if (this.timer) {
			clearTimeout(this.timer);
		}
		this.timer = null;
		const s = this.state;
		if (!s) {
			return;
		}
		const due = retryIn === undefined ? nextAt(s, this.now()) : this.clock() + retryIn;
		if (due !== null) {
			// A timer that keeps finding nothing to do waits longer each time, so
			// that no mistake in a game can ever keep a room spinning.
			const pause = this.idle > 1 ? Math.min(IDLE_PAUSE, 2 ** this.idle) : 0;
			const next = Math.max(due, this.clock() + pause);
			this.timer = setTimeout(
				() => {
					this.reached = Math.max(this.reached, next);
					this.change(() => {}, false);
				},
				Math.max(1, next - this.clock()),
			);
			this.setAlarm(next + ALARM_SLACK);
			return;
		}
		if (this.sockets().some((x) => x.id !== null)) {
			if (this.alarmAt !== null) {
				this.alarmAt = null;
				void this.ctx.storage.deleteAlarm();
			}
			return;
		}
		let empty = this.ctx.storage.kv.get<number>("emptySince");
		if (empty === undefined) {
			this.ctx.storage.kv.put("emptySince", (empty = Date.now()));
		}
		this.setAlarm(empty + this.keepFor());
	}

	/** Keeps the public list right, only calling it when something changed. */
	private list(): void {
		const s = this.state!;
		if (s.visibility !== "public") {
			if (this.listed !== "private") {
				this.listed = "private";
				// The room may have been public a moment ago, or before a restart.
				this.ctx.waitUntil(exports.Directory.getByName("public").remove(s.code));
			}
			return;
		}
		const players = seated(s).filter((p) => p.connected && !p.bot).length;
		const room: PublicRoom = {
			code: s.code,
			host: person(s, host(s) ?? "")?.name ?? "",
			players,
			seats: settings.room.maxPlayers - players,
			kind: s.kind,
			playing: inMatch(s),
		};
		const text = JSON.stringify(room);
		if (text === this.listed) {
			return;
		}
		this.listed = text;
		const directory = exports.Directory.getByName("public");
		this.ctx.waitUntil(players === 0 ? directory.remove(s.code) : directory.update(room));
	}

	private passOn(id: Id, x: number, y: number): void {
		if (!canSendLive(this.state!, id)) {
			return;
		}
		const now = Date.now();
		if (now - (this.lastLive.get(id) ?? 0) < 900 / settings.live.perSecond) {
			return;
		}
		this.lastLive.set(id, now);
		for (const other of this.sockets()) {
			if (other.id !== null && other.id !== id) {
				this.send(other.ws, { t: "live", id, x, y });
			}
		}
	}

	/** About 20 messages a second, with room for a burst. */
	private withinBudget(ws: WebSocket): boolean {
		const now = Date.now();
		const b = this.budgets.get(ws) ?? { left: 60, at: now };
		b.left = Math.min(60, b.left + ((now - b.at) / 1000) * 20) - 1;
		b.at = now;
		this.budgets.set(ws, b);
		return b.left >= 0;
	}
}

function parse(raw: string): ClientMessage | null {
	let m: unknown;
	try {
		m = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof m !== "object" || m === null) {
		return null;
	}
	const { t, a, x, y, key, name, look } = m as Record<string, unknown>;
	if (t === "join") {
		return {
			t,
			look,
			...(typeof key === "string" && { key }),
			...(typeof name === "string" && { name }),
		};
	}
	if (t === "act" && typeof a === "object" && a !== null && typeof (a as Action).do === "string") {
		return { t, a: a as Action };
	}
	if (
		t === "live" &&
		typeof x === "number" &&
		typeof y === "number" &&
		Math.abs(x) <= 10_000 &&
		Math.abs(y) <= 10_000
	) {
		return { t, x: Math.round(x), y: Math.round(y) };
	}
	return null;
}
