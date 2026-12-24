const STEP = 30_000;
const LETTERS = "abcdefghijklmnopqrstuvwxyz234567";

/** Random letters and digits that can't be mistaken for each other, 5 bits each. It is base32. */
export const randomText = (length: number) =>
	[...crypto.getRandomValues(new Uint8Array(length))].map((byte) => LETTERS[byte % 32]).join("");

function fromBase32(text: string) {
	const bits = [...text].map((c) => LETTERS.indexOf(c).toString(2).padStart(5, "0")).join("");
	return Uint8Array.from(bits.match(/.{8}/g) ?? [], (byte) => Number.parseInt(byte, 2));
}

export const stepAt = (time: number) => Math.floor(time / STEP);

/** The six digits an authenticator app shows in that step: RFC 6238 with its usual settings. */
export async function codeAt(secret: string, step: number) {
	const key = await crypto.subtle.importKey(
		"raw",
		fromBase32(secret),
		{ name: "HMAC", hash: "SHA-1" },
		false,
		["sign"],
	);
	const counter = new DataView(new ArrayBuffer(8));
	counter.setBigUint64(0, BigInt(step));
	const mac = new DataView(await crypto.subtle.sign("HMAC", key, counter.buffer));
	const offset = mac.getUint8(19) & 15;
	const number = mac.getUint32(offset) & 0x7fffffff;
	return `${number % 1_000_000}`.padStart(6, "0");
}
