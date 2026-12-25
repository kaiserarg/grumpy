import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { helloSchema, open, openSigned, seal } from "../../src/gate/envelope.ts";
import type { ToService, Welcome } from "../../src/gate/messages.ts";
import { sign } from "../../src/gate/sign.ts";
import { newKeys, type TestKeys } from "./service.ts";

/** One client's WebSocket, just enough of it: whole frames of text, and closing. */
class ServerSocket {
	closed = false;
	#stream: Duplex;
	constructor(request: IncomingMessage, stream: Duplex, onText: (text: string) => void) {
		this.#stream = stream;
		const accept = createHash("sha1")
			.update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
			.digest("base64");
		stream.write(
			`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
		);
		let buffer: Buffer = Buffer.alloc(0);
		stream.on("error", () => {});
		// A killed process only says that it is done sending.
		stream.on("end", () => stream.end());
		stream.on("close", () => {
			this.closed = true;
		});
		stream.on("data", (chunk: Buffer) => {
			buffer = Buffer.concat([buffer, chunk]);
			while (buffer.length >= 6) {
				let length = (buffer[1] ?? 0) & 0x7f;
				let at = 2;
				if (length === 126) {
					if (buffer.length < 8) return;
					length = buffer.readUInt16BE(2);
					at = 4;
				} else if (length === 127) {
					if (buffer.length < 14) return;
					length = Number(buffer.readBigUInt64BE(2));
					at = 10;
				}
				if (buffer.length < at + 4 + length) return;
				const mask = buffer.subarray(at, at + 4);
				const data = Buffer.from(buffer.subarray(at + 4, at + 4 + length));
				for (let i = 0; i < length; i++) data[i] = (data[i] ?? 0) ^ (mask[i % 4] ?? 0);
				const opcode = (buffer[0] ?? 0) & 0x0f;
				buffer = buffer.subarray(at + 4 + length);
				if (opcode === 1) onText(data.toString());
				if (opcode === 8) stream.end();
			}
		});
	}
	#frame(opcode: number, data: Buffer) {
		const head =
			data.length < 126
				? Buffer.from([0x80 | opcode, data.length])
				: Buffer.from([0x80 | opcode, 127, ...Buffer.alloc(8)]);
		if (data.length >= 126) head.writeBigUInt64BE(BigInt(data.length), 2);
		if (!this.closed) this.#stream.write(Buffer.concat([head, data]));
	}
	send(text: string) {
		this.#frame(1, Buffer.from(text));
	}
	close(code: number, reason = "") {
		this.#frame(8, Buffer.concat([Buffer.from([code >> 8, code & 0xff]), Buffer.from(reason)]));
		this.#stream.end();
	}
	/** As when a cable is pulled. */
	cut() {
		this.#stream.destroy();
	}
}

/** The service's end of the protocol, on this machine. What to do with each message is up to the test. */
export async function fakeService(serverId: string) {
	const keys = await newKeys();
	const messages: ToService[] = [];
	const self = {
		keys,
		messages,
		url: "",
		/** The connector's public key, set when it "enrolls". */
		connectorKey: "",
		/** Signs the welcome. Another key makes this an impostor. */
		welcomeKeys: keys as TestKeys,
		/** Says it has each answer. */
		confirm: true,
		/** Answers pings. */
		alive: true,
		connections: 0,
		badHellos: 0,
		socket: null as ServerSocket | null,
		seq: 0,
		answers: (): Extract<ToService, { type: "answer" }>[] =>
			messages.flatMap((message) => (message.type === "answer" ? [message] : [])),
		async send(
			content: Parameters<typeof seal<"to-server">>[1],
			as = keys,
			given?: number,
		): Promise<string> {
			const seq = given ?? ++self.seq;
			const text = await seal("to-server", content, { serverId, seq, now: Date.now(), keys: as });
			self.socket?.send(text);
			return text;
		},
		stop: (): Promise<void> =>
			new Promise<void>((resolve) => {
				self.socket?.cut();
				server.close(() => resolve());
				server.closeAllConnections();
			}),
	};
	let lastSeq = 0;
	const server = createServer();
	server.on("upgrade", (request, stream) => {
		self.connections++;
		const challenge = crypto.randomUUID();
		let ready = false;
		let work: Promise<void> = Promise.resolve();
		const take = async (text: string) => {
			if (!ready) {
				const hello = await openSigned("hello", helloSchema, text, self.connectorKey);
				if (!hello.ok || hello.body.challenge !== challenge) {
					self.badHellos++;
					return socket.close(4003);
				}
				const welcome: Welcome = { v: 1, serverId, challenge: hello.body.ownChallenge, lastSeq };
				ready = true;
				self.socket = socket;
				return socket.send(JSON.stringify(await sign("to-server", welcome, self.welcomeKeys)));
			}
			const opened = await open("to-service", text, {
				publicKey: self.connectorKey,
				serverId,
				now: Date.now(),
				seen: ({ seq }) => {
					if (seq <= lastSeq) return false;
					lastSeq = seq;
					return true;
				},
			});
			if (!opened.ok) throw new Error(`The connector sent something wrong: ${opened.reason}`);
			messages.push(opened.body);
			if (opened.body.type === "answer" && self.confirm) {
				await self.send({ type: "received", answerTo: opened.body.answerId });
			}
		};
		const socket = new ServerSocket(request, stream, (text) => {
			if (text === "ping") {
				if (self.alive) socket.send("pong");
				return;
			}
			work = work.then(() => take(text));
		});
		socket.send(JSON.stringify({ type: "challenge", challenge }));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	self.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return self;
}
