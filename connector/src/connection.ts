import { z } from "zod";
import { type Keys, open, openSigned, seal, welcomeSchema } from "../../src/gate/envelope.ts";
import type { Hello, ServerInfo, ToServer } from "../../src/gate/messages.ts";
import { type Signed, sign, toBase64 } from "../../src/gate/sign.ts";
import type { Answered } from "./dispatch.ts";
import type { Replay } from "./replay.ts";

/** Close codes of the service. */
export const REPLACED = 4001;
export const BAD_PROOF = 4003;

export type Waits = {
	/** Between tries to connect: doubled from the first to the longest, less a random part. */
	first: number;
	longest: number;
	/** After the service refused who we are, or another connector took our place. */
	refused: number;
	/** For the handshake to finish. */
	handshake: number;
	ping: number;
	/** Without a word from the service, the connection counts as dead. */
	silence: number;
	/** An answer the service hasn't confirmed by then is sent again. */
	resend: number;
};
const WAITS: Waits = {
	first: 1000,
	longest: 60_000,
	refused: 5 * 60_000,
	handshake: 15_000,
	ping: 30_000,
	silence: 90_000,
	resend: 60_000,
};

export type ConnectionOptions = {
	service: string;
	serverId: string;
	workspaceKey: string;
	keys: Keys;
	replay: Replay;
	/** What to tell the service about this server. Sent on connecting, and again when it changes. */
	about: () => Promise<ServerInfo>;
	unanswered: () => Answered[];
	/** Gets only messages that are signed, for this server, on time and new. */
	onMessage: (message: Signed<ToServer>) => void;
	log: (line: string) => void;
	now?: () => number;
	waits?: Partial<Waits>;
};

const challengeSchema = z.object({
	type: z.literal("challenge"),
	challenge: z.string().min(16).max(128),
});

/** Keeps one WebSocket open to the service, for as long as this server is enrolled. */
export class Connection {
	#options: ConnectionOptions;
	#waits: Waits;
	#now: () => number;
	#socket: WebSocket | null = null;
	/** Whether both sides have proved who they are on this socket. */
	#ready = false;
	#stopped = false;
	#failures = 0;
	#retry: ReturnType<typeof setTimeout> | undefined;
	/** When each answer was last sent on this socket. */
	#sentAt = new Map<string, number>();
	/** Numbers must arrive in order, so messages are sealed and sent one after the other. */
	#sending: Promise<void> = Promise.resolve();
	#lastAbout = "";

	constructor(options: ConnectionOptions) {
		this.#options = options;
		this.#waits = { ...WAITS, ...options.waits };
		this.#now = options.now ?? Date.now;
	}

	get connected() {
		return this.#ready;
	}

	start() {
		this.#connect();
	}

	stop() {
		this.#stopped = true;
		clearTimeout(this.#retry);
		this.#socket?.close(1000);
	}

	/** Sends it if there is a connection. If not, it goes out with the others after reconnecting. */
	answer(answered: Answered) {
		const socket = this.#socket;
		if (!socket || !this.#ready) return;
		this.#sentAt.set(answered.answerId, this.#now());
		this.#send(socket, { type: "answer", ...answered });
	}

	#send(socket: WebSocket, content: Parameters<typeof seal<"to-service">>[1]) {
		const { replay, serverId, keys, log } = this.#options;
		this.#sending = this.#sending
			.then(async () => {
				if (socket !== this.#socket || !this.#ready) return;
				const seq = await replay.nextSeq();
				socket.send(await seal("to-service", content, { serverId, seq, now: this.#now(), keys }));
			})
			.catch((error: Error) => log(`Can't send: ${error.message}`));
	}

	async #sendAbout(socket: WebSocket) {
		const about = await this.#options.about();
		const text = JSON.stringify(about);
		if (text === this.#lastAbout) return;
		this.#lastAbout = text;
		this.#send(socket, { type: "about", about });
	}

	#connect() {
		const { service, serverId, log } = this.#options;
		const url = new URL("/api/connector/connect", service);
		url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
		url.searchParams.set("server", serverId);

		const socket = new WebSocket(url);
		this.#socket = socket;
		this.#sentAt.clear();
		this.#lastAbout = "";
		const ownChallenge = toBase64(crypto.getRandomValues(new Uint8Array(32)));
		let heard = performance.now();
		let greeted = false;
		let ticking: ReturnType<typeof setInterval> | undefined;

		let over = false;
		const lost = (code: number) => {
			if (over) return;
			over = true;
			clearTimeout(handshake);
			clearInterval(ticking);
			if (this.#ready) this.#failures = 0;
			this.#ready = false;
			this.#socket = null;
			if (this.#stopped) return;
			const wait = this.#waitAfter(code);
			log(`Not connected (${code}). Trying again in ${Math.ceil(wait / 1000)} s`);
			this.#retry = setTimeout(() => this.#connect(), wait);
		};
		// Closing waits for the other side, which may be gone, so this doesn't wait for `close`.
		const drop = (why: string) => {
			log(why);
			lost(0);
			socket.close();
		};
		const handshake = setTimeout(
			() => drop("The service didn't finish the handshake"),
			this.#waits.handshake,
		);

		const greet = async (text: string) => {
			const { challenge } = challengeSchema.parse(JSON.parse(text));
			const hello: Hello = {
				v: 1,
				serverId,
				challenge,
				ownChallenge,
				lastSeq: this.#options.replay.lastSeq(),
			};
			socket.send(JSON.stringify(await sign("hello", hello, this.#options.keys)));
		};
		const welcome = async (text: string) => {
			const opened = await openSigned("to-server", welcomeSchema, text, this.#options.workspaceKey);
			if (!opened.ok) throw new Error(opened.reason);
			if (opened.body.serverId !== serverId || opened.body.challenge !== ownChallenge) {
				throw new Error("The service answered another connection");
			}
			clearTimeout(handshake);
			if (over) return;
			this.#ready = true;
			log("Connected");
			ticking = setInterval(() => {
				if (performance.now() - heard > this.#waits.silence) {
					return drop("The service went silent");
				}
				socket.send("ping");
				this.#sendAbout(socket).catch((error: Error) => log(error.message));
				const old = this.#now() - this.#waits.resend;
				for (const answer of this.#options.unanswered()) {
					if ((this.#sentAt.get(answer.answerId) ?? 0) <= old) this.answer(answer);
				}
			}, this.#waits.ping);
			await this.#sendAbout(socket);
			for (const answer of this.#options.unanswered()) this.answer(answer);
		};
		const receive = async (text: string) => {
			if (over) return;
			if (!greeted) {
				greeted = true;
				return greet(text);
			}
			if (!this.#ready) return welcome(text);
			const opened = await open("to-server", text, {
				publicKey: this.#options.workspaceKey,
				serverId,
				now: this.#now(),
				seen: this.#options.replay.seen,
			});
			// Not a reason to hang up: a forged or late message must not cut off the real ones.
			if (!opened.ok) return log(`Refused a message: ${opened.reason}`);
			this.#options.onMessage(JSON.parse(text) as Signed<ToServer>);
		};

		// One at a time and in order, because a later number makes an earlier one look old.
		let receiving: Promise<void> = Promise.resolve();
		socket.addEventListener("message", ({ data }) => {
			heard = performance.now();
			if (data === "pong") return;
			receiving = receiving
				.then(() => receive(typeof data === "string" ? data : ""))
				.catch((error: Error) => {
					if (this.#ready) log(`Can't take a message: ${error.message}`);
					else drop(`The handshake failed: ${error.message}`);
				});
		});
		socket.addEventListener("close", ({ code }) => lost(code));
		socket.addEventListener("error", () => lost(1006));
	}

	/** Growing waits with a random part, so that a thousand servers don't all come back at once. */
	#waitAfter(code: number) {
		const { first, longest, refused } = this.#waits;
		if (code === REPLACED || code === BAD_PROOF) return refused * (0.75 + Math.random() / 4);
		const full = Math.min(longest, first * 2 ** Math.min(this.#failures++, 20));
		return full * (0.5 + Math.random() / 2);
	}
}

/** Close codes of the service. */
export const REPLACED = 4001;
export const REMOVED = 4002;
export const BAD_PROOF = 4003;

export type Waits = {
	/** Between tries to connect: doubled from the first to the longest, less a random part. */
	first: number;
	longest: number;
	/** After the service refused who we are, or another connector took our place. */
	refused: number;
	/** For the handshake to finish. */
	handshake: number;
	ping: number;
	/** Without a word from the service, the connection counts as dead. */
	silence: number;
	/** An answer the service hasn't confirmed by then is sent again. */
	resend: number;
};
const WAITS: Waits = {
	first: 1000,
	longest: 60_000,
	refused: 5 * 60_000,
	handshake: 15_000,
	ping: 30_000,
	silence: 90_000,
	resend: 60_000,
};

export type ConnectionOptions = {
	service: string;
	serverId: string;
	workspaceKey: string;
	keys: Keys;
	replay: Replay;
	/** What to tell the service about this server. Sent on connecting, and again when it changes. */
	about: () => Promise<ServerInfo>;
	unanswered: () => Answered[];
	/** Gets only messages that are signed, for this server, on time and new. */
	onMessage: (message: Signed<ToServer>) => void;
	log: (line: string) => void;
	now?: () => number;
	waits?: Partial<Waits>;
};

const challengeSchema = z.object({
	type: z.literal("challenge"),
	challenge: z.string().min(16).max(128),
});

/** Keeps one WebSocket open to the service, for as long as this server is enrolled. */
export class Connection {
	#options: ConnectionOptions;
	#waits: Waits;
	#now: () => number;
	#socket: WebSocket | null = null;
	/** Whether both sides have proved who they are on this socket. */
	#ready = false;
	#stopped = false;
	#failures = 0;
	#retry: ReturnType<typeof setTimeout> | undefined;
	/** When each answer was last sent on this socket. */
	#sentAt = new Map<string, number>();
	/** Numbers must arrive in order, so messages are sealed and sent one after the other. */
	#sending: Promise<void> = Promise.resolve();
	#lastAbout = "";

	constructor(options: ConnectionOptions) {
		this.#options = options;
		this.#waits = { ...WAITS, ...options.waits };
		this.#now = options.now ?? Date.now;
	}

	get connected() {
		return this.#ready;
	}

	start() {
		this.#connect();
	}

	stop() {
		this.#stopped = true;
		clearTimeout(this.#retry);
		this.#socket?.close(1000);
	}

	/** Sends it if there is a connection. If not, it goes out with the others after reconnecting. */
	answer(answered: Answered) {
		const socket = this.#socket;
		if (!socket || !this.#ready) return;
		this.#sentAt.set(answered.answerId, this.#now());
		this.#send(socket, { type: "answer", ...answered });
	}

	#send(socket: WebSocket, content: Parameters<typeof seal<"to-service">>[1]) {
		const { replay, serverId, keys, log } = this.#options;
		this.#sending = this.#sending
			.then(async () => {
				if (socket !== this.#socket || !this.#ready) return;
				const seq = await replay.nextSeq();
				socket.send(await seal("to-service", content, { serverId, seq, now: this.#now(), keys }));
			})
			.catch((error: Error) => log(`Can't send: ${error.message}`));
	}

	async #sendAbout(socket: WebSocket) {
		const about = await this.#options.about();
		const text = JSON.stringify(about);
		if (text === this.#lastAbout) return;
		this.#lastAbout = text;
		this.#send(socket, { type: "about", about });
	}

	#connect() {
		const { service, serverId, log } = this.#options;
		const url = new URL("/api/connector/connect", service);
		url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
		url.searchParams.set("server", serverId);

		const socket = new WebSocket(url);
		this.#socket = socket;
		this.#sentAt.clear();
		this.#lastAbout = "";
		const ownChallenge = toBase64(crypto.getRandomValues(new Uint8Array(32)));
		let heard = performance.now();
		let greeted = false;
		let ticking: ReturnType<typeof setInterval> | undefined;

		let over = false;
		const lost = (code: number) => {
			if (over) return;
			over = true;
			clearTimeout(handshake);
			clearInterval(ticking);
			if (this.#ready) this.#failures = 0;
			this.#ready = false;
			this.#socket = null;
			if (this.#stopped) return;
			const wait = this.#waitAfter(code);
			log(`Not connected (${code}). Trying again in ${Math.ceil(wait / 1000)} s`);
			this.#retry = setTimeout(() => this.#connect(), wait);
		};
		// Closing waits for the other side, which may be gone, so this doesn't wait for `close`.
		const drop = (why: string) => {
			log(why);
			lost(0);
			socket.close();
		};
		const handshake = setTimeout(
			() => drop("The service didn't finish the handshake"),
			this.#waits.handshake,
		);

		const greet = async (text: string) => {
			const { challenge } = challengeSchema.parse(JSON.parse(text));
			const hello: Hello = {
				v: 1,
				serverId,
				challenge,
				ownChallenge,
				lastSeq: this.#options.replay.lastSeq(),
			};
			socket.send(JSON.stringify(await sign("hello", hello, this.#options.keys)));
		};
		const welcome = async (text: string) => {
			const opened = await openSigned("to-server", welcomeSchema, text, this.#options.workspaceKey);
			if (!opened.ok) throw new Error(opened.reason);
			if (opened.body.serverId !== serverId || opened.body.challenge !== ownChallenge) {
				throw new Error("The service answered another connection");
			}
			clearTimeout(handshake);
			if (over) return;
			this.#ready = true;
			log("Connected");
			ticking = setInterval(() => {
				if (performance.now() - heard > this.#waits.silence) {
					return drop("The service went silent");
				}
				socket.send("ping");
				this.#sendAbout(socket).catch((error: Error) => log(error.message));
				const old = this.#now() - this.#waits.resend;
				for (const answer of this.#options.unanswered()) {
					if ((this.#sentAt.get(answer.answerId) ?? 0) <= old) this.answer(answer);
				}
			}, this.#waits.ping);
			await this.#sendAbout(socket);
			for (const answer of this.#options.unanswered()) this.answer(answer);
		};
		const receive = async (text: string) => {
			if (over) return;
			if (!greeted) {
				greeted = true;
				return greet(text);
			}
			if (!this.#ready) return welcome(text);
			const opened = await open("to-server", text, {
				publicKey: this.#options.workspaceKey,
				serverId,
				now: this.#now(),
				seen: this.#options.replay.seen,
			});
			// Not a reason to hang up: a forged or late message must not cut off the real ones.
			if (!opened.ok) return log(`Refused a message: ${opened.reason}`);
			this.#options.onMessage(JSON.parse(text) as Signed<ToServer>);
		};

		// One at a time and in order, because a later number makes an earlier one look old.
		let receiving: Promise<void> = Promise.resolve();
		socket.addEventListener("message", ({ data }) => {
			heard = performance.now();
			if (data === "pong") return;
			receiving = receiving
				.then(() => receive(typeof data === "string" ? data : ""))
				.catch((error: Error) => {
					if (this.#ready) log(`Can't take a message: ${error.message}`);
					else drop(`The handshake failed: ${error.message}`);
				});
		});
		socket.addEventListener("close", ({ code }) => lost(code));
		socket.addEventListener("error", () => lost(1006));
	}

	/** Growing waits with a random part, so that a thousand servers don't all come back at once. */
	#waitAfter(code: number) {
		const { first, longest, refused } = this.#waits;
		if (code === REPLACED || code === REMOVED || code === BAD_PROOF)
			return refused * (0.75 + Math.random() / 4);
		const full = Math.min(longest, first * 2 ** Math.min(this.#failures++, 20));
		return full * (0.5 + Math.random() / 2);
	}
}
