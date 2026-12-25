import { type IncomingMessage, request } from "node:http";
import { Refusal } from "./executor.ts";

/**
 * The few things we ask of Docker, over its own socket. Whoever can use this socket is as good as root, so
 * nothing here takes a path or a body from outside: only a name that was checked, in a fixed place.
 */
export type Docker = {
	list: () => Promise<ListedContainer[]>;
	/** Null when there is no such container. Docker also finds one by the start of its id. */
	inspect: (name: string) => Promise<InspectedContainer | null>;
	/** The last lines, oldest first. Only the last `keep` bytes of them. */
	logs: (container: InspectedContainer, lines: number, keep: number) => Promise<LogTail>;
	/** Resolves to false when it already was that way. */
	start: (id: string) => Promise<boolean>;
	stop: (id: string) => Promise<boolean>;
	restart: (id: string) => Promise<boolean>;
};
export type LogTail = { bytes: Buffer; cut: boolean };

/** Only the fields we use. Everything can be missing, because other versions of Docker differ. */
export type ListedContainer = {
	Names?: string[] | null;
	Image?: string;
	State?: string;
	Status?: string;
	Created?: number;
	Ports?: { IP?: string; PrivatePort?: number; PublicPort?: number; Type?: string }[] | null;
	Labels?: Record<string, string> | null;
};
export type InspectedContainer = {
	Id: string;
	Name: string;
	Image: string;
	Created?: string;
	Path?: string;
	Args?: string[] | null;
	RestartCount?: number;
	State: {
		Status?: string;
		Running?: boolean;
		Paused?: boolean;
		Dead?: boolean;
		OOMKilled?: boolean;
		ExitCode?: number;
		Error?: string;
		StartedAt?: string;
		FinishedAt?: string;
		Health?: { Status?: string; FailingStreak?: number } | null;
	};
	Config: {
		Image?: string;
		User?: string;
		WorkingDir?: string;
		Tty?: boolean;
		Env?: string[] | null;
		Labels?: Record<string, string> | null;
		Healthcheck?: { Test?: string[] | null } | null;
	};
	HostConfig?: {
		AutoRemove?: boolean;
		Memory?: number;
		NanoCpus?: number;
		RestartPolicy?: { Name?: string } | null;
		Tmpfs?: Record<string, string> | null;
	};
	Mounts?: { Type?: string; Name?: string; Source?: string; Destination?: string; RW?: boolean }[];
	NetworkSettings?: {
		Ports?: Record<string, { HostIp?: string; HostPort?: string }[] | null> | null;
		Networks?: Record<string, { IPAddress?: string }> | null;
	};
};

const MB = 1024 * 1024;
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

export function dockerAt(socketPath: string | null, signal: AbortSignal): Docker {
	if (!socketPath) throw new Refusal("This server isn't set up for containers");

	const send = (method: "GET" | "POST", path: string) =>
		new Promise<IncomingMessage>((resolve, reject) => {
			const call = request({ socketPath, method, path, signal, agent: false }, resolve);
			call.on("error", (error: NodeJS.ErrnoException) =>
				reject(
					signal.aborted
						? new Error("Docker took too long to answer")
						: new Error(`Can't reach Docker on this server (${error.code ?? "unknown error"})`),
				),
			);
			call.end();
		});

	// Docker refuses versions of its API that are too old or too new, so it is asked for its own.
	let version: Promise<string> | null = null;
	const ownVersion = async () => {
		const response = await send("GET", "/_ping");
		response.resume();
		const found = response.headers["api-version"];
		return typeof found === "string" && /^\d+\.\d+$/.test(found) ? `/v${found}` : "";
	};
	const ask = async (method: "GET" | "POST", path: string) => {
		version ??= ownVersion();
		return send(method, `${await version}${path}`);
	};

	const text = async (response: IncomingMessage) => {
		const chunks: Buffer[] = [];
		let size = 0;
		for await (const chunk of response as AsyncIterable<Buffer>) {
			size += chunk.length;
			if (size > 16 * MB) throw new Error("Docker's answer is too long");
			chunks.push(chunk);
		}
		return Buffer.concat(chunks).toString("utf8");
	};
	const failure = async (response: IncomingMessage) => {
		const body = await text(response);
		let message = body;
		try {
			message = String((JSON.parse(body) as { message?: unknown }).message ?? body);
		} catch {}
		return new Error(`Docker said: ${message.trim().slice(0, 500) || response.statusCode}`);
	};
	const checked = (name: string) => {
		if (!NAME.test(name)) throw new Refusal("Use the container's name");
		return name;
	};
	const act = (action: "start" | "stop" | "restart") => async (id: string) => {
		const response = await ask("POST", `/containers/${checked(id)}/${action}`);
		if (response.statusCode !== 204 && response.statusCode !== 304) throw await failure(response);
		response.resume();
		return response.statusCode === 204;
	};

	return {
		list: async () => {
			const response = await ask("GET", "/containers/json?all=1");
			if (response.statusCode !== 200) throw await failure(response);
			return JSON.parse(await text(response)) as ListedContainer[];
		},
		inspect: async (name) => {
			const response = await ask("GET", `/containers/${checked(name)}/json`);
			if (response.statusCode === 404) {
				response.resume();
				return null;
			}
			if (response.statusCode !== 200) throw await failure(response);
			return JSON.parse(await text(response)) as InspectedContainer;
		},
		logs: async (container, lines, keep) => {
			const query = `stdout=1&stderr=1&timestamps=1&tail=${Math.trunc(lines)}`;
			const response = await ask("GET", `/containers/${checked(container.Id)}/logs?${query}`);
			if (response.statusCode !== 200) throw await failure(response);
			const tail = tailOf(keep);
			// With a terminal attached Docker sends the text as it is, and otherwise in frames.
			const take = container.Config.Tty ? tail.add : unframe(tail.add);
			for await (const chunk of response as AsyncIterable<Buffer>) take(chunk);
			return tail.end();
		},
		start: act("start"),
		stop: act("stop"),
		restart: act("restart"),
	};
}

/** Keeps the last bytes of what goes by, so a huge log never has to fit in memory. */
function tailOf(keep: number) {
	let chunks: Buffer[] = [];
	let size = 0;
	let cut = false;
	const shorten = () => {
		const all = Buffer.concat(chunks);
		cut ||= all.length > keep;
		chunks = [Buffer.from(all.subarray(Math.max(0, all.length - keep)))];
		size = chunks[0]?.length ?? 0;
	};
	return {
		add: (chunk: Buffer) => {
			chunks.push(chunk);
			size += chunk.length;
			if (size > keep * 2 + MB) shorten();
		},
		end: (): LogTail => {
			shorten();
			return { bytes: chunks[0] ?? Buffer.alloc(0), cut };
		},
	};
}

/**
 * Docker's frames: one byte for the stream, three empty, four for the length, and the text. Frames and the
 * chunks they arrive in have nothing to do with each other. Output and errors stay in the order they came.
 */
export function unframe(add: (text: Buffer) => void) {
	const header = Buffer.alloc(8);
	let inHeader = 0;
	let left = 0;
	return (chunk: Buffer) => {
		let at = 0;
		while (at < chunk.length) {
			if (left > 0) {
				const part = chunk.subarray(at, at + left);
				add(part);
				left -= part.length;
				at += part.length;
				continue;
			}
			const copied = chunk.copy(header, inHeader, at, at + 8 - inHeader);
			inHeader += copied;
			at += copied;
			if (inHeader < 8) return;
			if ((header[0] ?? 0) > 3 || header[1] || header[2] || header[3])
				throw new Error("Docker sent a log in a form we don't know");
			left = header.readUInt32BE(4);
			inHeader = 0;
		}
	};
}
