const encoder = new TextEncoder();
/** The most PBKDF2 rounds Workers allows. */
const ROUNDS = 100_000;

const toHex = (bytes: ArrayBuffer | Uint8Array) =>
	[...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (hex: string) =>
	new Uint8Array((hex.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16)));

export const newId = () => crypto.randomUUID();
export const newToken = () => toHex(crypto.getRandomValues(new Uint8Array(32)));
export const hashToken = async (token: string) =>
	toHex(await crypto.subtle.digest("SHA-256", encoder.encode(token)));

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, rounds: number) {
	const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, [
		"deriveBits",
	]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "PBKDF2", hash: "SHA-256", salt, iterations: rounds },
		key,
		256,
	);
	return new Uint8Array(bits);
}

export async function hashPassword(password: string) {
	const salt = crypto.getRandomValues(new Uint8Array(16));
	return `${ROUNDS}:${toHex(salt)}:${toHex(await derive(password, salt, ROUNDS))}`;
}

export async function checkPassword(password: string, stored: string) {
	const [rounds = "", salt = "", hash = ""] = stored.split(":");
	const actual = await derive(password, fromHex(salt), Number(rounds));
	const expected = fromHex(hash);
	return (
		actual.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(actual, expected)
	);
}
