import { env, exports } from "cloudflare:workers";
import {
	type Keys,
	open,
	openSigned,
	type seal,
	seal as sealMessage,
	welcomeSchema,
} from "../../src/gate/envelope";
import type { Answer, Approval, Challenge, Hello, Plan, ToServer } from "../../src/gate/messages";
import type { Operation } from "../../src/gate/operations";
import { exportPublic, hashOf, newKeyPair, type Signed, sign } from "../../src/gate/sign";
import { askable } from "../../src/worker/gate/ask";
import { gateOf } from "../../src/worker/gate/stub";

export async function newKeys(): Promise<Keys> {
	const pair = await newKeyPair(false);
	return { privateKey: pair.privateKey, publicKey: await exportPublic(pair.publicKey) };
}

/** Text messages of a socket, one at a time, and how it ended. */
export class Line {
	private messages: string[] = [];
	private wake = () => {};
	closed: { code: number; reason: string } | null = null;

	constructor(private socket: WebSocket) {
		socket.accept();
		socket.addEventListener("message", ({ data }) => {
			this.messages.push(data as string);
			this.wake();
		});
		socket.addEventListener("close", ({ code, reason }) => {
			this.closed = { code, reason };
			this.wake();
		});
	}
	send = (text: string) => this.socket.send(text);
	close = () => this.socket.close(1000, "");

	/** The next message, or null when nothing comes in time. */
	async next(ms = 5000): Promise<string | null> {
		if (!this.messages.length && !this.closed) await this.change(ms);
		return this.messages.shift() ?? null;
	}
	async end(ms = 5000) {
		if (!this.closed) await this.change(ms, () => this.closed !== null);
		return this.closed;
	}
	private async change(ms: number, enough = () => true) {
		const until = Date.now() + ms;
		do {
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, ms);
				this.wake = () => {
					clearTimeout(timer);
					resolve();
				};
			});
		} while (!enough() && Date.now() < until);
	}
}

const upgrade = (path: string, headers: Record<string, string> = {}) =>
	exports.default!.fetch(`https://app.test${path}`, {
		headers: { upgrade: "websocket", ...headers },
	});
export async function openLine(path: string, headers?: Record<string, string>) {
	const response = await upgrade(path, headers);
	return {
		status: response.status,
		line: response.webSocket ? new Line(response.webSocket) : null,
	};
}

/** What a real connector does with its connection, without doing anything on a server. */
export class FakeConnector {
	line!: Line;
	seq = 0;
	seen = 0;
	/** How far its clock is ahead, in milliseconds. */
	clockOff = 0;
	/** Received messages this test hasn't looked at yet. */
	private waiting: ToServer[] = [];

	private constructor(
		readonly workspaceId: string,
		readonly server: { id: string; name: string },
		readonly keys: Keys,
		public workspaceKey: string,
	) {}

	/** A server that has enrolled, in a workspace that exists. */
	static async enroll(workspaceId: string, name = "web-1") {
		const keys = await newKeys();
		const server = { id: crypto.randomUUID(), name };
		await env.DB.prepare(
			"INSERT INTO servers (id, workspace_id, name, public_key, created_at, enrolled_at) VALUES (?, ?, ?, ?, 1, 1)",
		)
			.bind(server.id, workspaceId, name, keys.publicKey)
			.run();
		const key = await gateOf(workspaceId).publicKey();
		return new FakeConnector(workspaceId, server, keys, key);
	}

	async connect() {
		const { line } = await openLine(`/api/connector/connect?server=${this.server.id}`);
		if (!line) throw new Error("No connection");
		this.line = line;
		const { challenge } = JSON.parse((await line.next()) ?? "") as Challenge;
		const ownChallenge = crypto.randomUUID();
		const hello: Hello = {
			v: 1,
			serverId: this.server.id,
			challenge,
			ownChallenge,
			lastSeq: this.seen,
			now: Date.now() + this.clockOff,
		};
		line.send(JSON.stringify(await sign("hello", hello, this.keys)));
		const text = await line.next();
		if (!text) return null;
		const welcome = await openSigned("to-server", welcomeSchema, text, this.workspaceKey);
		if (!welcome.ok || welcome.body.challenge !== ownChallenge) throw new Error("Not the service");
		return welcome.body;
	}

	/** The next message of this type, checked as the real one would. */
	async next<T extends ToServer["type"]>(type: T, ms?: number) {
		type Message = Extract<ToServer, { type: T }>;
		const known = this.waiting.findIndex((message) => message.type === type);
		if (known >= 0) return this.waiting.splice(known, 1)[0] as Message;
		for (;;) {
			const text = await this.line.next(ms);
			if (text === null) return null;
			const opened = await open("to-server", text, {
				publicKey: this.workspaceKey,
				serverId: this.server.id,
				now: Date.now(),
				seen: ({ seq }) => {
					if (seq <= this.seen) return false;
					this.seen = seq;
					return true;
				},
			});
			if (!opened.ok) throw new Error(opened.reason);
			if (opened.body.type === type) return opened.body as Message;
			this.waiting.push(opened.body);
		}
	}

	async seal(
		content: Parameters<typeof seal<"to-service">>[1],
		keys = this.keys,
		now = Date.now(),
	) {
		this.seq += 1;
		return sealMessage("to-service", content, {
			serverId: this.server.id,
			seq: this.seq,
			now,
			keys,
		});
	}

	/** Sends an answer and waits until the service has stored it. */
	async answer(operationId: string, answer: Answer, answerId: string = crypto.randomUUID()) {
		this.line.send(await this.seal({ type: "answer", answerId, operationId, answer }));
		const received = await this.next("received");
		if (received?.answerTo !== answerId) throw new Error("The answer wasn't received");
		return answerId;
	}

	/** Asks as an agent's token would. */
	async ask(operation: Operation, asker = { id: "agent-1", name: "Claude" }) {
		const known = await askable(env.DB, this.workspaceId, this.server.id);
		if (!known) throw new Error("Unknown server");
		const result = await gateOf(this.workspaceId).ask({ ...known, operation, asker });
		if (!result.ok) throw new Error(result.error);
		return result.record;
	}

	/** A change that waits for a person, as far as the plan. */
	async propose(operation: Operation = WRITE, change: Partial<Plan> = {}) {
		const { id } = await this.ask(operation);
		await this.next("ask");
		const plan = this.plan(id, operation, change);
		await this.answer(id, { state: "waiting", plan, planHash: await hashOf(plan) });
		return { id, plan, planHash: await hashOf(plan) };
	}

	plan(operationId: string, operation: Operation, change: Partial<Plan> = {}): Plan {
		return {
			v: 1,
			operationId,
			serverId: this.server.id,
			operation,
			policyHash: "0".repeat(64),
			decision: { outcome: "approve", critical: false, reason: "Changes wait", ruleId: null },
			summary: "Write /srv/app/.env.example",
			preview: {
				type: "file",
				path: "/srv/app/.env.example",
				before: "OLD-LINE",
				after: "NEW-LINE",
				mode: "0644",
			},
			before: "a",
			after: "b",
			rows: null,
			undoable: true,
			createdAt: Date.now(),
			...change,
		};
	}

	async approval(
		{ id, planHash }: { id: string; planHash: string },
		phone: Keys,
		change: Partial<Approval> = {},
	): Promise<Signed<Approval>> {
		const now = Date.now();
		return sign(
			"approval",
			{
				v: 1,
				operationId: id,
				serverId: this.server.id,
				planHash,
				issuedAt: now,
				expiresAt: now + 60_000,
				nonce: crypto.randomUUID(),
				...change,
			},
			phone,
		);
	}
}

export const WRITE: Operation = {
	kind: "file.write",
	path: "/srv/app/.env.example",
	content: "NEW-LINE",
};
export const DONE: Answer = {
	state: "done",
	output: { type: "nothing" },
	undoable: true,
	plan: null,
};
export const text = (value: string): Answer => ({
	state: "done",
	output: { type: "text", text: value, truncated: false, hidden: 0 },
	undoable: false,
	plan: null,
});
