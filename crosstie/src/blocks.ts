// The text of a page: statements that name the facts they come from. Nothing here needs a server: browsers use it too.

export type Bit = { type: "text" | "strong" | "code"; text: string } | { type: "cite"; to: string[] };
export type Block = { type: "title" | "heading" | "text" | "item"; bits: Bit[]; backed: boolean };

/** How a fact is named in a page: by the start of its id. */
export const BY_ID = "[a-z2-7]{8,26}";
/** The heading a model puts over what it found no fact for. */
export const UNKNOWN = "Not in the memory";

const listOf = (name: string) => `\\[(${name}(?:\\s*,\\s*${name})*)\\]`;
const split = (text: string) => text.split(",").map((one) => one.trim());

export const citesIn = (text: string, name = BY_ID) => [
	...new Set([...text.matchAll(new RegExp(listOf(name), "g"))].flatMap((match) => split(match[1]!))),
];

/**
 * The few things a page is made of. Not markdown in general: no links, pictures or HTML, so what is in the memory can't
 * put any on the page. `backed` is false for a statement that names no fact.
 */
export function blocksOf(body: string, name = BY_ID): Block[] {
	const found: { type: Block["type"]; text: string }[] = [];
	let open = false;
	for (const raw of body.split("\n")) {
		const line = raw.trim();
		const heading = /^(#{1,6})\s+(.*)/.exec(line);
		const item = /^(?:[-*•]|\d+[.)])\s+(.*)/.exec(line);
		if (!line || /^([-*_])\1{2,}$/.test(line)) open = false;
		else if (heading) {
			found.push({ type: heading[1] === "#" && !found.length ? "title" : "heading", text: heading[2]! });
			open = false;
		} else if (item) {
			found.push({ type: "item", text: item[1]! });
			open = true;
		} else if (open) found.at(-1)!.text += ` ${line}`;
		else {
			found.push({ type: "text", text: line });
			open = true;
		}
	}
	const cite = new RegExp(listOf(name));
	let unknown = false;
	return found.map(({ type, text }, i) => {
		if (type === "heading") unknown = text.trim().toLowerCase().startsWith(UNKNOWN.toLowerCase());
		const leadsIn = type === "text" && text.endsWith(":") && found[i + 1]?.type === "item";
		const says = type === "text" || type === "item";
		return { type, bits: bitsOf(text, name), backed: !says || unknown || leadsIn || cite.test(text) };
	});
}

function bitsOf(text: string, name: string): Bit[] {
	const bits: Bit[] = [];
	let from = 0;
	const plain = (to: number) => {
		if (to > from) bits.push({ type: "text", text: text.slice(from, to) });
	};
	for (const match of text.matchAll(new RegExp(`${listOf(name)}|\\*\\*(.+?)\\*\\*|\`([^\`]+)\``, "g"))) {
		plain(match.index);
		from = match.index + match[0].length;
		if (match[1]) bits.push({ type: "cite", to: split(match[1]) });
		else if (match[2]) {
			// A fact may be named inside the bold part.
			for (const bit of bitsOf(match[2], name))
				bits.push(bit.type === "text" ? { type: "strong", text: bit.text } : bit);
		} else bits.push({ type: "code", text: match[3]! });
	}
	plain(text.length);
	return bits;
}

export const textOf = ({ bits }: Block) =>
	bits
		.map((bit) => ("text" in bit ? bit.text : ""))
		.join("")
		.replace(/\s+/g, " ")
		.trim();
