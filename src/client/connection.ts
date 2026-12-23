import type { Action, Id, Look } from "../game/types.ts";
import type { RoomView } from "../game/view.ts";
import { closeCodes, ping, pong } from "../protocol.ts";
import type { ClientMessage, ServerMessage } from "../protocol.ts";

export type Status =
	| "connecting"
	| "joining"
	| "in"
	| "elsewhere"
	| "left"
	| "removed"
	| "noRoom"
	| "tooFast";

export interface Snapshot {
	status: Status;
	view: RoomView | null;
	error: { about: string; text: string } | null;
	live: Record<Id, { x: number; y: number }>;
}

const ended: Record<number, Status> = {
	[closeCodes.elsewhere]: "elsewhere",
	[closeCodes.left]: "left",
	[closeCodes.removed]: "removed",
	[closeCodes.noRoom]: "noRoom",
	[closeCodes.tooFast]: "tooFast",
};

/**
 * One room, as this browser knows it. It keeps the connection up, holds the
 * latest view, and knows the room's clock. Screens only read from it and send
 * actions, so they can be redrawn without touching any of this.
 */
export class Connection {
	private snap: Snapshot = { status: "connecting", view: null, error: null, live: {} };
	private listeners = new Set<() => void>();
	private ws: WebSocket | null = null;
	private tries = 0;
	private stopped = false;
	private pinger: ReturnType<typeof setInterval> | undefined;
	private pinged = 0;
	private roundTrip = 0;
	private offset = 0;
	private lastLive = 0;
	readonly code: string;

	constructor(code: string) {
		this.code = code;
	}

	start(): void {
		this.stopped = false;
		this.connect();
	}

	stop(): void {
		this.stopped = true;
		clearInterval(this.pinger);
		this.ws?.close();
	}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};
	get = (): Snapshot => this.snap;

	/** The room's clock, as well as this browser can tell. */
	now = (): number => Date.now() + this.offset;

	join(name: string, look: Look): void {
		this.send({ t: "join", name, look });
	}

	act = (a: Action): void => {
		this.update({ error: null });
		this.send({ t: "act", a });
	};

	/** Shares a hand or cursor, at most 5 times a second. */
	point(x: number, y: number): void {
		if (Date.now() - this.lastLive < 200) {
			return;
		}
		this.lastLive = Date.now();
		this.send({ t: "live", x: Math.round(x), y: Math.round(y) });
	}

	private get keyName(): string {
		return `room-key:${this.code}`;
	}

	private update(change: Partial<Snapshot>): void {
		this.snap = { ...this.snap, ...change };
		for (const l of this.listeners) {
			l();
		}
	}

	private send(m: ClientMessage): void {
		if (this.ws?.readyState === WebSocket.OPEN) {
			this.ws.send(JSON.stringify(m));
		}
	}

	private connect(): void {
		const ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/rooms/${this.code}/ws`);
		this.ws = ws;
		ws.onopen = () => {
			this.tries = 0;
			const key = localStorage.getItem(this.keyName);
			if (key) {
				this.send({ t: "join", key });
			} else {
				this.update({ status: "joining" });
			}
			clearInterval(this.pinger);
			const beat = () => {
				this.pinged = performance.now();
				if (ws.readyState === WebSocket.OPEN) {
					ws.send(ping);
				}
			};
			this.pinger = setInterval(beat, 8000);
			beat();
		};
		ws.onmessage = (e: MessageEvent<string>) => {
			if (e.data === pong) {
				this.roundTrip = performance.now() - this.pinged;
				return;
			}
			this.receive(JSON.parse(e.data) as ServerMessage);
		};
		ws.onclose = (e) => {
			clearInterval(this.pinger);
			if (this.stopped || this.ws !== ws) {
				return;
			}
			const end = ended[e.code];
			if (end) {
				if (end === "left" || end === "removed") {
					localStorage.removeItem(this.keyName);
				}
				this.update({ status: end });
				return;
			}
			this.update({ status: "connecting" });
			setTimeout(
				() => {
					if (!this.stopped) {
						this.connect();
					}
				},
				Math.min(5000, 300 * 2 ** this.tries++),
			);
		};
	}

	private receive(m: ServerMessage): void {
		switch (m.t) {
			case "joined":
				localStorage.setItem(this.keyName, m.key);
				this.update({ status: "in", error: null });
				return;
			case "view": {
				this.offset = m.v.now + this.roundTrip / 2 - Date.now();
				const moved = m.v.phase.seq !== this.snap.view?.phase.seq;
				this.update({ view: m.v, ...(moved && { live: {}, error: null }) });
				return;
			}
			case "live":
				this.update({ live: { ...this.snap.live, [m.id]: { x: m.x, y: m.y } } });
				return;
			case "error":
				// The room forgot us, for example after a long break. Join again by name.
				if (m.about === "join" && this.snap.status !== "joining") {
					localStorage.removeItem(this.keyName);
					this.update({ status: "joining", error: null });
				} else {
					this.update({ error: { about: m.about, text: m.text } });
				}
		}
	}
}
