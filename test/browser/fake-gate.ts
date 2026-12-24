import type { Page, WebSocketRoute } from "playwright/test";
import { KINDS } from "../../src/gate/operations";
import type { AgentToken, Device, OperationRecord, Server } from "../../src/gate/records";

/**
 * Answers for the door's API in the page itself, so that a screen can be tried in every state without a
 * server. The real path is tested in test/path.
 */
export async function fakeGate(page: Page, workspaceId: string) {
	const gate = {
		servers: [] as Server[],
		agents: [] as AgentToken[],
		devices: [] as Device[],
		operations: [] as OperationRecord[],
		online: [] as string[],
		/** The addresses asked for, without the part they share. */
		asked: [] as string[],
		/** Changes one operation, or adds it, and tells the open page. */
		tell(operation: OperationRecord) {
			gate.operations = [operation, ...gate.operations.filter(({ id }) => id !== operation.id)];
			for (const socket of sockets) socket.send(JSON.stringify({ operation: slim(operation) }));
		},
		/** Breaks the live connection, and keeps new ones from opening until `connect`. */
		async cut() {
			closed = true;
			for (const socket of sockets) await socket.close();
			sockets.clear();
		},
		connect() {
			closed = false;
		},
	};
	let closed = false;
	const sockets = new Set<WebSocketRoute>();
	const base = `/api/workspaces/${workspaceId}/gate`;
	await page.routeWebSocket(new RegExp(`${base}/operations/live$`), (socket) => {
		if (closed) return void socket.close();
		sockets.add(socket);
		socket.onMessage((message) => {
			if (message === "ping") socket.send("pong");
		});
		socket.send(JSON.stringify({ online: gate.online }));
	});
	await page.route(`**${base}/**`, async (route) => {
		const { pathname, searchParams, search } = new URL(route.request().url());
		const path = pathname.slice(base.length);
		gate.asked.push(`${route.request().method()} ${path}${search}`);
		const [, subject = "", id, action] = path.split("/");
		if (subject !== "operations") {
			const list = gate[subject as "servers" | "agents" | "devices"];
			return list ? route.fulfill({ json: { [subject]: list } }) : route.fulfill({ status: 404 });
		}
		const known = gate.operations.find((operation) => operation.id === id);
		if (id && !known) return route.fulfill({ status: 404, json: { error: "Not found" } });
		if (known && action === "undo") {
			const undo = operation({
				id: `undo-${known.id}`,
				askedBy: "Ann",
				operation: { kind: "undo", operationId: known.id },
				summary: `Undo: ${known.summary}`,
				state: "sent",
				undoes: known.id,
			});
			gate.tell(undo);
			return route.fulfill({ json: { operation: undo } });
		}
		if (known) return route.fulfill({ json: { operation: known } });
		const states = searchParams.get("state")?.split(",");
		const agent = gate.agents.find((token) => token.id === searchParams.get("agent"));
		const before = gate.operations.find((o) => o.id === searchParams.get("before"));
		const found = gate.operations
			.filter((o) => !states || states.includes(o.state))
			.filter((o) => !searchParams.has("serverId") || o.serverId === searchParams.get("serverId"))
			.filter((o) => !searchParams.has("changes") || KINDS[o.operation.kind].changes)
			.filter((o) => !searchParams.has("agent") || o.askedBy === agent?.name)
			.filter((o) => !before || o.createdAt < before.createdAt)
			.sort((a, b) => b.createdAt - a.createdAt);
		const operations = found.slice(0, 50).map(slim);
		return route.fulfill({ json: { operations, more: found.length > 50 } });
	});
	return gate;
}

/** Lists and live messages come without the plan. */
const slim = (record: OperationRecord): OperationRecord => ({ ...record, plan: null });

export function operation(fields: Partial<OperationRecord> = {}): OperationRecord {
	const now = Date.now();
	return {
		id: crypto.randomUUID(),
		serverId: "s1",
		serverName: "web-1",
		askedBy: "Claude Code",
		operation: { kind: "file.delete", path: "/srv/app/cache.json" },
		state: "waiting",
		summary: "Delete /srv/app/cache.json",
		plan: null,
		planHash: null,
		answer: null,
		decidedBy: null,
		undoable: false,
		undoneBy: null,
		undoes: null,
		createdAt: now,
		updatedAt: now,
		...fields,
	};
}

export function server(fields: Partial<Server> = {}): Server {
	const now = Date.now();
	return {
		id: "s1",
		name: "web-1",
		online: true,
		inPlan: true,
		enrolledAt: now,
		lastSeenAt: now,
		about: null,
		policy: null,
		inPlan: true,
		...fields,
	};
}
