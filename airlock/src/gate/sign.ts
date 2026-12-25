import { canonical, type Json } from "./canonical.ts";

/**
 * Signatures for everything that crosses a trust boundary. One algorithm throughout, ECDSA P-256 with
 * SHA-256, because every phone browser can keep such a key without letting anyone export it.
 */
const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;
const SIGNATURE = { name: "ECDSA", hash: "SHA-256" } as const;

/** Spelled out, because the browser, the Worker and Node each name it differently. */
export type KeyPair = { publicKey: CryptoKey; privateKey: CryptoKey };

export type Signed<T> = {
	body: T;
	/** `keyId` of the key that signed. It says which key to try, and is never trusted by itself. */
	key: string;
	signature: string;
};

export const toBase64 = (bytes: ArrayBuffer | Uint8Array) =>
	btoa(String.fromCharCode(...new Uint8Array(bytes)))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
export const fromBase64 = (text: string) =>
	Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

const encode = (text: string) => new TextEncoder().encode(text);

/** SHA-256 of a value's canonical text, in hex. */
export async function hashOf(value: Json) {
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encode(canonical(value))));
	return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const newKeyPair = (extractable: boolean) =>
	crypto.subtle.generateKey(ALGORITHM, extractable, ["sign", "verify"]) as Promise<KeyPair>;

/** A public key as text, to send and store. */
export const exportPublic = async (key: CryptoKey) =>
	toBase64((await crypto.subtle.exportKey("raw", key)) as ArrayBuffer);
export const importPublic = (text: string) =>
	crypto.subtle.importKey("raw", fromBase64(text), ALGORITHM, true, ["verify"]);

/** A short name for a public key. People compare it on two screens when pairing. */
export const keyId = async (publicKey: string) => (await hashOf(publicKey)).slice(0, 32);

/** `purpose` is signed too, so a signature made for one kind of message is useless as another. */
const bytesFor = (purpose: string, body: Json) =>
	encode(`airlock/1/${purpose}\n${canonical(body)}`);

export async function sign<T>(
	purpose: Purpose,
	body: T,
	keys: { privateKey: CryptoKey; publicKey: string },
): Promise<Signed<T>> {
	const bytes = bytesFor(purpose, body as Json);
	const signature = await crypto.subtle.sign(SIGNATURE, keys.privateKey, bytes);
	return { body, key: await keyId(keys.publicKey), signature: toBase64(signature) };
}

/** Whether `publicKey` signed exactly this. Time, server and replay are for the caller to check. */
export async function verify<T>(purpose: Purpose, message: Signed<T>, publicKey: string) {
	try {
		return await crypto.subtle.verify(
			SIGNATURE,
			await importPublic(publicKey),
			fromBase64(message.signature),
			bytesFor(purpose, message.body as Json),
		);
	} catch {
		return false;
	}
}

/** to-server: service to connector. to-service: the other way. approval: a person's phone. */
export type Purpose = "to-server" | "to-service" | "approval" | "hello";
