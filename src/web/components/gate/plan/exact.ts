/**
 * Characters that someone can't see, or that change the order of what they see: control and format
 * characters, odd spaces, and fillers that look like nothing. An agent could hide text with them.
 */
const UNSEEN =
	/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}\p{Cn}\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2800\u3164\uffa0\u{e0100}-\u{e01ef}]|\u034f|[\ufe00-\ufe0f]|(?! )\p{Zs}/u;

const NAMES: Record<string, string> = { "\r": "CR", "\t": "TAB", "\n": "LF", "\u00a0": "NBSP" };

export type Part = { text: string; hidden: boolean };

const nameOf = (character: string) =>
	NAMES[character] ??
	`U+${(character.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}`;

/**
 * Splits text into what can be shown as it is and names for what can't be seen. `keep` holds characters
 * that the page does show, such as the tabs that indent a file.
 */
export function reveal(text: string, keep = ""): Part[] {
	if (!UNSEEN.test(text)) return text ? [{ text, hidden: false }] : [];
	const parts: Part[] = [];
	let plain = "";
	for (const character of text) {
		if (keep.includes(character) || !UNSEEN.test(character)) {
			plain += character;
			continue;
		}
		if (plain) parts.push({ text: plain, hidden: false });
		plain = "";
		parts.push({ text: nameOf(character), hidden: true });
	}
	if (plain) parts.push({ text: plain, hidden: false });
	return parts;
}

/** Whether text anywhere in a value would be shown by name. Line breaks and tabs are too common to warn of. */
export function hasUnseen(value: unknown): boolean {
	if (typeof value === "string") return UNSEEN.test(value.replace(/[\n\t]/g, ""));
	if (typeof value !== "object" || value === null) return false;
	return Object.entries(value).some(([key, inner]) => hasUnseen(key) || hasUnseen(inner));
}
