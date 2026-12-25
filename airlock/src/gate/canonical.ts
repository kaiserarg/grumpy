export type Json = null | boolean | number | string | Json[] | { [key: string]: Json | undefined };

/**
 * One exact text for a value, so that everyone who hashes or signs it gets the same bytes: keys in code
 * unit order, no spaces, `undefined` fields left out. Refuses numbers that JSON can't hold exactly.
 */
export function canonical(value: Json): string {
	if (value === null || typeof value === "boolean") return String(value);
	if (typeof value === "number") {
		if (!Number.isSafeInteger(value) || Object.is(value, -0)) {
			throw new TypeError("Only whole numbers can be signed. Send others as text");
		}
		return String(value);
	}
	if (typeof value === "string") {
		if (!value.isWellFormed()) throw new TypeError("Text with half a character can't be signed");
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	const fields = Object.keys(value)
		.filter((key) => value[key] !== undefined)
		.sort()
		.map((key) => `${canonical(key)}:${canonical(value[key] as Json)}`);
	return `{${fields.join(",")}}`;
}
