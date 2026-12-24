import { chown, lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Keys } from "../../src/gate/envelope.ts";
import { exportPublic, fromBase64, newKeyPair, toBase64 } from "../../src/gate/sign.ts";
import { writeWhole } from "./local.ts";

type Stored = { v: 1; publicKey: string; privateKey: string };
const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;

/** The server's own key. It is made here, and only its public half ever leaves. */
export const keyFile = (folder: string) => join(folder, "key.json");

/** A new key and the text to store it as. Nothing is written yet. */
export async function newServerKey() {
	const pair = await newKeyPair(true);
	const publicKey = await exportPublic(pair.publicKey);
	const privateKey = toBase64(
		(await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer,
	);
	return { publicKey, text: JSON.stringify({ v: 1, publicKey, privateKey } satisfies Stored) };
}

/**
 * Writes a file that belongs to whoever owns the folder it is in. Enrolling runs as root, and the
 * connector, which has to read it afterwards, doesn't.
 */
export async function writeOwn(folder: string, name: string, text: string) {
	const file = join(folder, name);
	await writeWhole(file, text, 0o600);
	if (process.getuid?.() !== 0) return;
	const { uid, gid } = await lstat(folder);
	await chown(file, uid, gid);
}

/** Refuses a key that other users on this server could have read. */
export async function loadKeys(folder: string): Promise<Keys> {
	const file = keyFile(folder);
	const found = await lstat(file).catch(() => null);
	if (!found) throw new Error("This server isn't enrolled yet. Run: airlock enroll URL CODE");
	if (!found.isFile() || found.mode & 0o077) {
		throw new Error(`${file} must be a file that only its owner can read (mode 0600)`);
	}
	const { publicKey, privateKey } = JSON.parse(await readFile(file, "utf8")) as Stored;
	return {
		publicKey,
		privateKey: await crypto.subtle.importKey("pkcs8", fromBase64(privateKey), ALGORITHM, false, [
			"sign",
		]),
	};
}
