/**
 * Web Push: a message to a browser through its maker's push service, which sees neither the text nor who
 * it is for beyond the browser. RFC 8291 for the encryption, RFC 8292 for saying who sends.
 */
const encoder = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;

export const toUrl = (bytes: ArrayBuffer | Uint8Array) =>
	btoa(String.fromCharCode(...new Uint8Array(bytes)))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
export const fromUrl = (text: string): Bytes =>
	Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

const join = (...parts: Uint8Array[]): Bytes => {
	const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
	let at = 0;
	for (const part of parts) {
		all.set(part, at);
		at += part.length;
	}
	return all;
};

const CURVE = { name: "ECDH", namedCurve: "P-256" };
/** Fails when it isn't a point on the curve. */
export const importBrowserKey = (p256dh: string) =>
	crypto.subtle.importKey("raw", fromUrl(p256dh), CURVE, false, []);

async function derive(secret: Bytes, salt: Bytes, info: Bytes, length: number) {
	const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
	return new Uint8Array(
		await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8),
	);
}

export type Browser = { endpoint: string; p256dh: string; auth: string };

/** `fixed` is only for the test with the standard's own example. Otherwise both are new each time. */
export async function encrypt(
	text: string,
	{ p256dh, auth }: Omit<Browser, "endpoint">,
	fixed?: { salt: Bytes; keys: CryptoKeyPair },
): Promise<Bytes> {
	const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
	const ours =
		fixed?.keys ??
		((await crypto.subtle.generateKey(CURVE, true, ["deriveBits"])) as CryptoKeyPair);
	const ourPublic = new Uint8Array(
		(await crypto.subtle.exportKey("raw", ours.publicKey)) as ArrayBuffer,
	);
	const shared = new Uint8Array(
		await crypto.subtle.deriveBits(
			// The Workers types call it `$public`, but the name that works is the standard one.
			{
				name: "ECDH",
				public: await importBrowserKey(p256dh),
			} as unknown as SubtleCryptoDeriveKeyAlgorithm,
			ours.privateKey,
			256,
		),
	);
	const both = join(encoder.encode("WebPush: info\0"), fromUrl(p256dh), ourPublic);
	const secret = await derive(shared, fromUrl(auth), both, 32);
	const key = await derive(secret, salt, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
	const iv = await derive(secret, salt, encoder.encode("Content-Encoding: nonce\0"), 12);
	const encrypted = await crypto.subtle.encrypt(
		{ name: "AES-GCM", iv },
		await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]),
		// 2 marks the last record, and here the only one.
		join(encoder.encode(text), new Uint8Array([2])),
	);
	const recordSize = new Uint8Array([0, 0, 16, 0]);
	return join(
		salt,
		recordSize,
		new Uint8Array([ourPublic.length]),
		ourPublic,
		new Uint8Array(encrypted),
	);
}

const SIGNING = { name: "ECDSA", namedCurve: "P-256" };
export type SenderKey = { publicKey: string; privateKey: string };

export async function newSenderKey(): Promise<SenderKey> {
	const pair = (await crypto.subtle.generateKey(SIGNING, true, [
		"sign",
		"verify",
	])) as CryptoKeyPair;
	return {
		publicKey: toUrl((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
		privateKey: toUrl((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer),
	};
}

async function authorization(endpoint: string, origin: string, key: SenderKey) {
	const part = (value: object) => toUrl(encoder.encode(JSON.stringify(value)));
	const claims = {
		aud: new URL(endpoint).origin,
		exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
		sub: origin,
	};
	const token = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
	const signature = await crypto.subtle.sign(
		{ name: "ECDSA", hash: "SHA-256" },
		await crypto.subtle.importKey("pkcs8", fromUrl(key.privateKey), SIGNING, false, ["sign"]),
		encoder.encode(token),
	);
	return `vapid t=${token}.${toUrl(signature)}, k=${key.publicKey}`;
}

/** `gone` means that this browser will never get anything there again. */
export async function push(
	browser: Browser,
	text: string,
	{ key, origin, seconds }: { key: SenderKey; origin: string; seconds: number },
): Promise<"sent" | "gone" | "failed"> {
	const response = await fetch(browser.endpoint, {
		method: "POST",
		headers: {
			authorization: await authorization(browser.endpoint, origin, key),
			"content-encoding": "aes128gcm",
			"content-type": "application/octet-stream",
			ttl: String(seconds),
			urgency: "high",
		},
		body: await encrypt(text, browser),
		redirect: "manual",
		signal: AbortSignal.timeout(10_000),
	});
	await response.body?.cancel();
	if (response.status === 404 || response.status === 410) return "gone";
	return response.ok ? "sent" : "failed";
}
