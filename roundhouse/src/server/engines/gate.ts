// A door with a key, in front of an engine that listens on a socket file. For engines that ask for their key on some
// addresses only: the socket is in a folder nobody else can open, and this is the one way to it.
import { timingSafeEqual } from "node:crypto";
import { request as ask, createServer } from "node:http";

const same = (given: string, right: string) => {
	const [a, b] = [Buffer.from(given), Buffer.from(right)];
	return a.length === b.length && timingSafeEqual(a, b);
};

/** Listens on 127.0.0.1 and passes on what comes with the key. */
export async function openGate(socket: string, key: string) {
	const server = createServer((from, to) => {
		if (!same(from.headers.authorization ?? "", `Bearer ${key}`)) {
			from.resume();
			to.writeHead(401).end();
			return;
		}
		const { authorization: _, ...headers } = from.headers;
		const through = ask({ socketPath: socket, path: from.url, method: from.method, headers }, (answer) => {
			to.writeHead(answer.statusCode ?? 502, answer.headers);
			answer.pipe(to);
			answer.on("error", () => to.destroy());
		});
		through.on("error", () => (to.headersSent ? to.destroy() : to.writeHead(502).end()));
		// The engine goes on writing an answer nobody wants unless it is told.
		to.on("close", () => through.destroy());
		from.pipe(through);
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	return {
		port: (server.address() as { port: number }).port,
		close: () => {
			server.close();
			server.closeAllConnections();
		},
	};
}
