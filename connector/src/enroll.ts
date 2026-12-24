import { lstat, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { enrollResponseSchema } from "../../src/gate/envelope.ts";
import { importPublic, keyId } from "../../src/gate/sign.ts";
import type { Settings } from "./executor.ts";
import { keyFile, newServerKey, writeOwn } from "./keys.ts";
import { type Folders, writeWhole } from "./local.ts";
import { newReplay } from "./replay.ts";

const LOCAL = ["localhost", "127.0.0.1", "[::1]"];

/** The service's address, without a path. Only encrypted, except to this same machine. */
export function serviceAddress(text: string) {
	const url = URL.canParse(text) ? new URL(text) : null;
	const safe =
		url?.protocol === "https:" || (url?.protocol === "http:" && LOCAL.includes(url.hostname));
	if (!url || !safe || url.username || url.password) {
		throw new Error("Use the address the app shows, starting with https://");
	}
	return url.origin;
}

const exists = async (file: string) => (await lstat(file).catch(() => null)) !== null;

/**
 * Connects this server to a workspace, once. Makes the server's key, trades the one-time code for the
 * workspace's key, and keeps that: from then on nobody else's messages count, whatever the service says.
 * The folders must exist already.
 */
export async function enroll({
	service,
	code,
	hostname,
	at,
	replace = false,
}: {
	service: string;
	code: string;
	hostname: string;
	at: Folders;
	/** Enroll again over an earlier one. Phones accepted before have to be accepted again. */
	replace?: boolean;
}) {
	const address = serviceAddress(service);
	const again = (await exists(keyFile(at.connector))) || (await exists(at.settingsFile));
	if (again && !replace) {
		throw new Error(
			"This server is already enrolled. To give it a new key and a new workspace, add --replace",
		);
	}
	const old: Partial<Settings> = (await exists(at.settingsFile))
		? JSON.parse(await readFile(at.settingsFile, "utf8"))
		: {};

	const key = await newServerKey();
	// Written first: if this folder can't be written to, the code isn't used up.
	const pending = "key.new.json";
	await writeOwn(at.connector, pending, key.text);
	try {
		const response = await fetch(`${address}/api/connector/enroll`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ code: code.trim(), publicKey: key.publicKey, hostname }),
			redirect: "error",
			signal: AbortSignal.timeout(30_000),
		}).catch(() => {
			throw new Error(`${address} can't be reached from this server`);
		});
		const answer: unknown = await response.json().catch(() => null);
		if (!response.ok) {
			const { error } = (answer ?? {}) as { error?: unknown };
			throw new Error(typeof error === "string" ? error : `${address} answered ${response.status}`);
		}
		const parsed = enrollResponseSchema.safeParse(answer);
		const usable =
			parsed.success && (await importPublic(parsed.data.workspaceKey).catch(() => null));
		if (!parsed.success || !usable) {
			throw new Error(`${address} gave an answer that isn't an enrollment`);
		}
		const { serverId, serverName, workspaceKey } = parsed.data;
		const settings: Settings = {
			folders: [],
			databases: {},
			dockerSocket: null,
			...old,
			serverId,
			service: address,
			workspaceKey,
			devices: [],
			stateFolder: at.connector,
		};
		// Settings go last, because the connector starts from them.
		await newReplay(at.connector);
		await writeOwn(at.connector, "key.json", key.text);
		await writeSettings(at, settings);
		return { serverId, serverName, workspaceKeyId: await keyId(workspaceKey) };
	} finally {
		await unlink(join(at.connector, pending)).catch(() => {});
	}
}

/** Root's file, which the connector's group may read. It can hold database passwords. */
export async function writeSettings(at: Folders, settings: Settings) {
	const owner =
		process.getuid?.() === 0 ? { uid: 0, gid: (await lstat(at.connector)).gid } : undefined;
	await writeWhole(at.settingsFile, `${JSON.stringify(settings, null, "\t")}\n`, 0o640, owner);
}
