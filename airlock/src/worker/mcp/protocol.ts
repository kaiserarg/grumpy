import type { Context } from "hono";
import { product } from "../../shared/product";
import type { AppEnv } from "../http";

/**
 * The two generations of the Model Context Protocol. A modern request carries its version in `_meta` and
 * in headers. An older client starts with `initialize`. Neither gets a session: every request stands alone.
 */
export const MODERN = "2026-07-28";
export const LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const VERSIONS = [MODERN, ...LEGACY];

const META = "io.modelcontextprotocol/";
export const serverInfo = {
	name: product.name.toLowerCase(),
	title: product.name,
	version: "0.1.0",
};

export type Message = {
	id?: string | number;
	method: string;
	params: Record<string, unknown>;
};

/** An error of the protocol itself, with the HTTP status it goes out with. */
export class ProtocolError extends Error {
	constructor(
		readonly code: number,
		message: string,
		readonly status: 200 | 400 | 404 = 400,
		readonly data?: unknown,
	) {
		super(message);
	}
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The id to answer to, even when the rest is wrong. */
export function idOf(sent: unknown) {
	const id = isObject(sent) ? sent.id : undefined;
	return typeof id === "string" || Number.isSafeInteger(id) ? (id as string | number) : undefined;
}

/** An older client may answer a question from the server. We never ask any, so there is nothing to do with it. */
export const isReply = (sent: unknown) =>
	isObject(sent) && !("method" in sent) && ("result" in sent || "error" in sent);

export function readMessage(sent: unknown): Message {
	if (Array.isArray(sent)) throw new ProtocolError(-32600, "Send one message at a time");
	if (!isObject(sent) || sent.jsonrpc !== "2.0" || typeof sent.method !== "string") {
		throw new ProtocolError(-32600, "Not a JSON-RPC 2.0 request");
	}
	const id = idOf(sent);
	if ("id" in sent && id === undefined) {
		throw new ProtocolError(-32600, "The id must be text or a whole number");
	}
	const params = sent.params ?? {};
	if (!isObject(params)) throw new ProtocolError(-32602, "params must be an object");
	return { id, method: sent.method, params };
}

/** Text that doesn't fit in a header arrives as =?base64?...?=. */
function decode(header: string | undefined) {
	const encoded = header?.match(/^=\?base64\?(.*)\?=$/)?.[1];
	if (encoded === undefined) return header;
	try {
		const bytes = Uint8Array.from(atob(encoded), (letter) => letter.charCodeAt(0));
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return undefined;
	}
}

const mismatch = (header: string) =>
	new ProtocolError(-32020, `Header mismatch: ${header} is missing or differs from the body`);

const unsupported = (requested: string) =>
	new ProtocolError(-32022, "Unsupported protocol version", 400, {
		supported: VERSIONS,
		requested,
	});

/** Finds out which generation a message is from, and checks what that one demands. */
export function isModern(c: Context<AppEnv>, { method, params, id }: Message) {
	const header = c.req.header("mcp-protocol-version");
	const meta = isObject(params._meta) ? params._meta : {};
	const version = meta[`${META}protocolVersion`];
	if (version === undefined) {
		// An older client's first message names its version in the body.
		if (method === "initialize") return false;
		if (header === undefined && method !== "server/discover") return false;
		if (header !== undefined && LEGACY.includes(header)) return false;
		if (header !== undefined && header !== MODERN) throw unsupported(header);
		// Notifications don't have to carry it.
		if (id === undefined) return true;
		throw new ProtocolError(-32602, `_meta must have ${META}protocolVersion`);
	}
	if (typeof version !== "string") {
		throw new ProtocolError(-32602, `${META}protocolVersion must be text`);
	}
	if (header !== version) throw mismatch("MCP-Protocol-Version");
	if (LEGACY.includes(version)) return false;
	if (version !== MODERN) throw unsupported(version);
	if (id === undefined) return true;
	if (c.req.header("mcp-method") !== method) throw mismatch("Mcp-Method");
	if (method === "tools/call" && decode(c.req.header("mcp-name")) !== params.name) {
		throw mismatch("Mcp-Name");
	}
	if (!isObject(meta[`${META}clientCapabilities`])) {
		throw new ProtocolError(-32602, `_meta must have ${META}clientCapabilities`);
	}
	return true;
}

/** Adds what each generation expects around a result. */
export const finish = (result: object, modern: boolean) =>
	modern
		? { resultType: "complete", ...result, _meta: { [`${META}serverInfo`]: serverInfo } }
		: result;

export const discovery = (instructions: string) => ({
	supportedVersions: VERSIONS,
	capabilities: { tools: {} },
	instructions,
	...CACHE,
});

/** The answer to an older client's first message: its own version if we know it, or our newest old one. */
export const welcome = (requested: unknown, instructions: string) => ({
	protocolVersion: LEGACY.find((version) => version === requested) ?? LEGACY[0],
	capabilities: { tools: {} },
	serverInfo,
	instructions,
});

/** The list of tools holds nothing private. */
export const CACHE = { ttlMs: 60 * 60 * 1000, cacheScope: "public" };
