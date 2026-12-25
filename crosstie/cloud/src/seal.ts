// What a browser keeps for us between two steps: it can't be read or changed there, and it runs out.

const encoder = new TextEncoder();
const keyOf = async (secret: string, use: string) =>
	crypto.subtle.deriveKey(
		{ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encoder.encode(use) },
		await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]),
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt", "decrypt"],
	);

export async function seal(secret: string, use: string, value: unknown, seconds: number): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const text = encoder.encode(JSON.stringify({ until: Date.now() + seconds * 1000, value }));
	const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyOf(secret, use), text);
	return Buffer.concat([iv, new Uint8Array(data)]).toString("base64url");
}
/** Null for anything that we didn't seal for this use, or that is too old. */
export async function unseal<T>(secret: string, use: string, text: string | undefined): Promise<T | null> {
	if (!text) return null;
	try {
		const all = new Uint8Array(Buffer.from(text, "base64url"));
		const data = await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: all.slice(0, 12) },
			await keyOf(secret, use),
			all.slice(12),
		);
		const { until, value } = JSON.parse(new TextDecoder().decode(data));
		return until > Date.now() ? value : null;
	} catch {
		return null;
	}
}
