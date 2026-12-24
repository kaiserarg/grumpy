import { type Keys, openSigned, seal, welcomeSchema } from "../../src/gate/envelope";
import type { Challenge, Hello, ServerInfo } from "../../src/gate/messages";
import { exportPublic, newKeyPair, sign } from "../../src/gate/sign";

const ABOUT: ServerInfo = {
	hostname: "web-1.internal",
	version: "0.1.0",
	policyHash: "0".repeat(64),
	policy: { version: 1, rules: [] },
	databases: ["shop"],
	devices: [],
	paused: false,
};

/** A server's connector for browser tests: enrolls with a code and stays connected, and does nothing else. */
export async function pretendServer(app: string, code: string) {
	const pair = await newKeyPair(false);
	const keys: Keys = {
		privateKey: pair.privateKey,
		publicKey: await exportPublic(pair.publicKey),
	};
	const response = await fetch(`${app}/api/connector/enroll`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ code, publicKey: keys.publicKey, hostname: ABOUT.hostname }),
	});
	const answer = await response.json();
	if (!response.ok) throw new Error(answer.error);
	const { serverId, workspaceKey } = answer as { serverId: string; workspaceKey: string };

	let seq = 0;
	let socket: WebSocket;
	return {
		serverId,
		async connect(about: Partial<ServerInfo> = {}) {
			const address = new URL(`${app}/api/connector/connect?server=${serverId}`);
			address.protocol = "ws:";
			socket = new WebSocket(address);
			const next = () =>
				new Promise<string>((resolve, reject) => {
					socket.addEventListener("message", ({ data }) => resolve(data), { once: true });
					socket.addEventListener("close", ({ reason }) => reject(new Error(reason)), {
						once: true,
					});
				});
			const { challenge } = JSON.parse(await next()) as Challenge;
			const ownChallenge = crypto.randomUUID();
			const hello: Hello = { v: 1, serverId, challenge, ownChallenge, lastSeq: 0, now: Date.now() };
			socket.send(JSON.stringify(await sign("hello", hello, keys)));
			const welcome = await openSigned("to-server", welcomeSchema, await next(), workspaceKey);
			if (!welcome.ok) throw new Error(welcome.reason);
			await this.tell(about);
		},
		/** Says something else about itself. */
		async tell(about: Partial<ServerInfo>) {
			seq += 1;
			const content = { type: "about" as const, about: { ...ABOUT, ...about } };
			socket.send(await seal("to-service", content, { serverId, seq, now: Date.now(), keys }));
		},
		stop: () => socket.close(),
	};
}
