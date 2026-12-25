import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { OperationRecord } from "../../gate/records";
import { ApiError, api } from "./api";
import { useWorkspace } from "./me";
import {
	append,
	applyChange,
	isCurrent,
	type OperationFilter,
	type OperationsPage,
	refreshed,
	withNews,
} from "./operation-list";

export type { OperationFilter } from "./operation-list";

const gate = (workspaceId: string) => `/workspaces/${workspaceId}/gate`;

/** Without a live connection, pages ask again this often. */
const POLL = 10_000;
/** The service answers "ping" without waking up, so this costs nothing. */
const PING = 25_000;
const PONG = 8_000;
/** Longest wait between two tries to connect. */
const MAX_WAIT = 30_000;

const lostAccess = (error: unknown) =>
	error instanceof ApiError && [401, 403, 404].includes(error.status);

type Change = (operation: OperationRecord) => void;

/**
 * One connection for each open workspace, shared by everything on the screen. It opens with the first
 * subscriber and closes with the last.
 */
class Live {
	readonly changes = new Set<Change>();
	/** Called when something may have been missed, or to ask again while there is no connection. */
	readonly reloads = new Set<() => void>();
	readonly watchers = new Set<() => void>();
	state: { live: boolean; online: string[] | undefined } = { live: false, online: undefined };
	private socket: WebSocket | undefined;
	private users = 0;
	private leaving: ReturnType<typeof setTimeout> | undefined;
	private failures = 0;
	private retry: ReturnType<typeof setTimeout> | undefined;
	private pong: ReturnType<typeof setTimeout> | undefined;
	private timers: ReturnType<typeof setInterval>[] = [];

	constructor(private readonly workspaceId: string) {}

	/** Returns how to stop. */
	use() {
		clearTimeout(this.leaving);
		if (++this.users === 1) {
			if (!this.timers.length) this.start();
			// Lost while nobody was using it.
			else if (!this.socket) this.connect();
		}
		return () => {
			if (--this.users) return;
			// Another page of the same workspace usually follows at once, and can use the same connection.
			this.leaving = setTimeout(() => this.stop(), 1000);
		};
	}

	/** Shows a change to everything that is open. */
	change(operation: OperationRecord) {
		for (const listener of this.changes) listener(operation);
	}

	private set(state: Partial<Live["state"]>) {
		this.state = { ...this.state, ...state };
		for (const watcher of this.watchers) watcher();
	}

	private start() {
		this.timers = [
			setInterval(() => this.ping(), PING),
			setInterval(() => {
				if (!this.state.live && document.visibilityState === "visible") this.reload();
			}, POLL),
		];
		document.addEventListener("visibilitychange", this.wake);
		window.addEventListener("online", this.wake);
		this.connect();
	}

	private stop() {
		for (const timer of this.timers) clearInterval(timer);
		this.timers = [];
		document.removeEventListener("visibilitychange", this.wake);
		window.removeEventListener("online", this.wake);
		clearTimeout(this.retry);
		this.drop();
		this.set({ live: false, online: undefined });
	}

	private drop() {
		clearTimeout(this.pong);
		this.pong = undefined;
		const socket = this.socket;
		this.socket = undefined;
		socket?.close();
	}

	private reload() {
		for (const reload of this.reloads) reload();
	}

	/** A phone that was asleep often holds a connection that is dead without knowing it. */
	private wake = () => {
		if (document.visibilityState !== "visible") return;
		if (this.state.live) return this.ping();
		this.failures = 0;
		this.connect();
	};

	private ping() {
		if (this.socket?.readyState !== WebSocket.OPEN || this.pong) return;
		this.socket.send("ping");
		this.pong = setTimeout(() => this.lost(), PONG);
	}

	private connect() {
		clearTimeout(this.retry);
		this.drop();
		const url = new URL(`/api${gate(this.workspaceId)}/operations/live`, location.href);
		url.protocol = url.protocol.replace("http", "ws");
		const socket = new WebSocket(url);
		this.socket = socket;
		socket.onopen = () => {
			if (socket !== this.socket) return;
			this.failures = 0;
			this.set({ live: true });
			// Whatever happened between the page's own request and now was sent to nobody.
			this.reload();
		};
		socket.onmessage = ({ data }) => {
			if (socket !== this.socket) return;
			clearTimeout(this.pong);
			this.pong = undefined;
			if (typeof data !== "string" || data === "pong") return;
			const message = JSON.parse(data) as { operation?: OperationRecord; online?: string[] };
			if (message.online) this.set({ online: message.online });
			if (message.operation) this.change(message.operation);
		};
		socket.onclose = () => {
			if (socket === this.socket) this.lost();
		};
	}

	private lost() {
		this.drop();
		// Which servers are online isn't known now, and an old answer would look like a current one.
		this.set({ live: false, online: undefined });
		clearTimeout(this.retry);
		if (!this.users) return;
		const wait = Math.min(MAX_WAIT, 1000 * 2 ** this.failures++);
		// Not all at the same moment, after the service restarts.
		this.retry = setTimeout(() => this.again(), wait * (0.5 + Math.random() / 2));
	}

	/**
	 * A WebSocket that is refused doesn't say why. A request does, and when the person lost access it also
	 * makes the app notice, so then there is no next try.
	 */
	private async again() {
		try {
			await api("GET", `${gate(this.workspaceId)}/operations?state=approved`);
		} catch (error) {
			if (!lostAccess(error)) this.lost();
			return;
		}
		if (this.users && !this.socket) this.connect();
	}
}

const connections = new Map<string, Live>();

function liveFor(workspaceId: string) {
	let live = connections.get(workspaceId);
	if (!live) {
		live = new Live(workspaceId);
		connections.set(workspaceId, live);
	}
	return live;
}

function useLive(workspaceId: string) {
	const live = liveFor(workspaceId);
	useEffect(() => live.use(), [live]);
	const state = useSyncExternalStore(
		useCallback(
			(watcher) => {
				live.watchers.add(watcher);
				return () => live.watchers.delete(watcher);
			},
			[live],
		),
		() => live.state,
	);
	return { live, state };
}

/** The ids of the servers that are connected now, or undefined while that isn't known. */
export function useOnline() {
	return useLive(useWorkspace().id).state.online;
}

/** Puts the operation that a request answered with on the screen, without waiting for the live message. */
export const showChange = (workspaceId: string, operation: OperationRecord) =>
	liveFor(workspaceId).change(operation);

/**
 * Something loaded from `path` that live changes are applied to. `join` puts a fresh answer together with
 * what is there. Changes that arrive during a request are applied to its answer again, which may be older.
 */
function useLiveApi<T, Answer>(
	path: string,
	apply: (data: T, operation: OperationRecord) => T,
	join: (old: T | undefined, answer: Answer) => T,
) {
	const { live, state } = useLive(useWorkspace().id);
	const [loaded, setLoaded] = useState<{ path: string; data?: T; error?: Error }>({ path });
	const during = useRef(new Set<OperationRecord[]>());
	const latest = useRef({ apply, join });
	latest.current = { apply, join };

	/** `join` gets the data as it is when the answer is here. */
	const load = useCallback(
		async <A>(from: string, put: (old: T | undefined, answer: A) => T) => {
			const missed: OperationRecord[] = [];
			during.current.add(missed);
			try {
				const answer = await api<A>("GET", from);
				setLoaded((old) => {
					const data = put(old.path === path ? old.data : undefined, answer);
					return { path, data: missed.reduce(latest.current.apply, data) };
				});
			} finally {
				during.current.delete(missed);
			}
		},
		[path],
	);
	const reload = useCallback(
		() =>
			load<Answer>(path, (old, answer) => latest.current.join(old, answer)).catch((error: Error) =>
				setLoaded((old) => {
					// A moment without a connection shouldn't replace what is on the page.
					return old.path === path && old.data && !lostAccess(error) ? old : { path, error };
				}),
			),
		[load, path],
	);
	useEffect(() => {
		const change = (operation: OperationRecord) => {
			for (const missed of during.current) missed.push(operation);
			setLoaded((old) =>
				old.path === path && old.data
					? { ...old, data: latest.current.apply(old.data, operation) }
					: old,
			);
		};
		live.changes.add(change);
		live.reloads.add(reload);
		reload();
		return () => {
			live.changes.delete(change);
			live.reloads.delete(reload);
		};
	}, [live, path, reload]);
	const current = loaded.path === path ? loaded : { path };
	return { data: current.data, error: current.error, live: state.live, reload, load };
}

/** What agents asked for, without their plans, newest first, kept up to date. `loadMore` adds the next 50; it throws. */
export function useOperations(filter: OperationFilter = {}) {
	const workspace = useWorkspace();
	const query = new URLSearchParams();
	if (filter.states?.length) query.set("state", filter.states.join());
	if (filter.serverId) query.set("serverId", filter.serverId);
	if (filter.changes) query.set("changes", "1");
	if (filter.agent) query.set("agent", filter.agent.id);
	const path = `${gate(workspace.id)}/operations?${query}`;
	const { data, error, live, reload, load } = useLiveApi<OperationsPage, OperationsPage>(
		path,
		(page, operation) => applyChange(page, operation, filter),
		refreshed,
	);
	return {
		data: data?.operations,
		more: data?.more ?? false,
		error,
		/** Whether changes arrive by themselves at the moment. If not, the page asks every few seconds. */
		live,
		reload,
		loadMore: async () => {
			const last = data?.operations.at(-1);
			if (!last) return;
			await load<OperationsPage>(`${path}&before=${encodeURIComponent(last.id)}`, (old, older) =>
				old ? append(old, older) : older,
			);
		},
	};
}

/** One operation with its whole plan, kept up to date. */
export function useOperation(id: string) {
	const workspace = useWorkspace();
	const { data, error, live, reload } = useLiveApi<OperationRecord, { operation: OperationRecord }>(
		`${gate(workspace.id)}/operations/${encodeURIComponent(id)}`,
		withNews,
		(known, { operation }) => (known && !isCurrent(known, operation) ? known : operation),
	);
	// What arrives live says that something changed, but leaves the plan out.
	useEffect(() => {
		const { changes } = liveFor(workspace.id);
		const change = (operation: OperationRecord) => {
			if (operation.id === id) reload();
		};
		changes.add(change);
		return () => {
			changes.delete(change);
		};
	}, [workspace.id, id, reload]);
	return { data, error, live, reload };
}

/** Asks the server to undo a change. The answer is a new operation, which waits for approval as any other. */
export async function askUndo(workspaceId: string, operationId: string) {
	const { operation } = await api<{ operation: OperationRecord }>(
		"POST",
		`${gate(workspaceId)}/operations/${encodeURIComponent(operationId)}/undo`,
	);
	showChange(workspaceId, operation);
	return operation;
}

/** Where a person reads an operation, and decides. */
export const operationPath = (workspaceId: string, operationId: string) =>
	`/w/${workspaceId}/approvals/${encodeURIComponent(operationId)}`;
