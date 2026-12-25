import { createHash } from "node:crypto";
import { fold, type Lang, type Tokens } from "./lex.ts";
import { definition, isData, language, type Span, scan, symbols } from "./symbols.ts";

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
/** Bigger files are data or generated. They are compared as a whole, by their words. */
const BIG = 4_000_000;
/** Line comparisons to look for a passage that moved, at most. */
const PATIENCE = 2_000_000;

/** A constant and its value, with a type perhaps. */
const SHORT = 200;
const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

/** What a tie covers in a file, wherever the file is. */
export type Part = { symbol?: string; lines?: [number, number]; signature?: boolean };
export type Spot = {
	hash: string;
	/** The hash when 'a' and "a" still counted as different. Older ties have that one. */
	was?: string;
	symbol?: string;
	lines?: [number, number];
};
export const isAt = (tie: { hash: string }, spot: Spot | null | undefined) =>
	spot?.hash === tie.hash || (spot?.was !== undefined && spot.was === tie.hash);
const hashes = (text: (quotes: boolean) => string) => {
	const [hash, was] = [sha(text(true)), sha(text(false))];
	return hash === was ? { hash } : { hash, was };
};

/** The content of one file, taken apart as far as somebody asks. */
export class Code {
	readonly size: number;
	readonly lang: Lang | "json" | "binary";
	readonly #data: Buffer | null = null;
	readonly #text: string = "";
	readonly #path: string;
	#tokens: Tokens | undefined;
	#symbols: Map<string, Span[]> | undefined;
	#starts: number[] | undefined;

	constructor(path: string, data: Buffer) {
		this.size = data.length;
		this.#path = path;
		if (data.subarray(0, 8000).includes(0)) {
			this.lang = "binary";
			this.#data = data;
			return;
		}
		this.#text = decode(data);
		this.lang = data.length > BIG ? "text" : language(path, this.#text);
	}

	get #cut(): Tokens {
		this.#tokens ??= scan(this.lang === "text" ? "" : this.#path, this.#text).tokens;
		return this.#tokens;
	}
	get symbols(): Map<string, Span[]> {
		if (this.lang === "binary" || this.lang === "text") return new Map();
		this.#symbols ??= symbols(this.lang, this.#cut);
		return this.#symbols;
	}
	get isData() {
		return this.lang === "binary" || isData(this.lang);
	}
	/** Where each line starts. A line break at the end doesn't start another one. */
	get starts(): number[] {
		if (!this.#starts) {
			this.#starts = [0];
			for (let at = this.#text.indexOf("\n"); at >= 0; at = this.#text.indexOf("\n", at + 1))
				if (at + 1 < this.#text.length) this.#starts.push(at + 1);
		}
		return this.#starts;
	}
	/** Cheap, to pass over files that can't have it. */
	mentions(word: string) {
		return this.#text.includes(word);
	}

	whole(): Spot {
		if (this.#data) return { hash: sha(this.#data) };
		return hashes((quotes) => fold(this.#cut, 0, this.#text.length, quotes));
	}
	symbol(name: string): Spot | null {
		const spans = this.symbols.get(name);
		if (!spans) return null;
		const from = Math.min(...spans.map((s) => s.from));
		const to = Math.max(...spans.map((s) => s.to));
		return {
			...hashes((quotes) => definition(this.#cut, spans, quotes)),
			symbol: name,
			lines: [this.#line(from), this.#line(to - 1)],
		};
	}
	/** Only what stands before the body, in every definition of the name. Null for what has no signature. */
	signature(name: string): Spot | null {
		const text = this.signatureText(name);
		if (text === null) return null;
		const { was: _, ...spot } = this.symbol(name)!;
		return { ...spot, hash: sha(`signature\n${text}`) };
	}
	signatureText(name: string): string | null {
		const own = name.split(".").at(-1);
		// "module.exports = { start }" names it once more, and says nothing about it.
		const spans = this.symbols
			.get(name)
			?.filter((span) => span.head || this.#text.slice(span.from, span.to) !== own);
		if (!spans?.length || !spans.every((span) => span.head)) return null;
		return spans.map((span) => fold(this.#cut, span.from, span.head!, true)).join("\n");
	}
	/** The one definition with this name, at any depth, that is short, has this value, and is set nowhere else. */
	constant(name: string, value: string): string | null {
		// In a manifest "version" is the one at the top, and not one that a dependency has.
		const names = [...this.symbols.keys()].filter(
			(key) => key === name || (!this.isData && key.endsWith(`.${name}`)),
		);
		if (names.length !== 1) return null;
		const spans = this.symbols.get(names[0]!)!;
		if (spans.length !== 1 || spans[0]!.head || this.length(names[0]!) > SHORT) return null;
		const text = fold(this.#cut, spans[0]!.from, spans[0]!.to);
		const has = new RegExp(`(?<![\\w$.-])["'\`]?${escaped(value)}["'\`]?[;,]?$`).test(text);
		const sets = this.#text.match(
			new RegExp(`(?<![\\w$])${escaped(name)}\\s*(?:[-+*/|&?]{0,2}=(?![=>])|:|\\+\\+|--)`, "g"),
		);
		return has && (sets?.length ?? 0) <= 1 ? names[0]! : null;
	}
	/** Characters in all definitions of a name. */
	length(name: string) {
		return (this.symbols.get(name) ?? []).reduce((sum, s) => sum + s.to - s.from, 0);
	}
	folded(from: number, to: number): string {
		const { starts } = this;
		if (from < 1 || to > starts.length || from > to) return "";
		return fold(this.#cut, starts[from - 1]!, starts[to] ?? this.#text.length);
	}
	lines(from: number, to: number): Spot | null {
		const text = this.lang === "binary" ? "" : this.folded(from, to);
		return text ? { hash: sha(text), lines: [from, to] } : null;
	}

	/** A passage with this hash and this many lines, the one nearest to where it was. */
	passage(hash: string, [from, to]: [number, number]): Spot | null {
		if (this.lang === "binary") return null;
		const count = this.starts.length;
		const height = to - from + 1;
		if (height > count) return null;
		if (count * height > PATIENCE) return this.#same(hash, from, to);
		for (let away = 0; away < count; away++)
			for (const at of away ? [from - away, from + away] : [from]) {
				const found = this.#same(hash, at, at + height - 1);
				if (found) return found;
			}
		return null;
	}
	#same(hash: string, from: number, to: number) {
		const spot = this.lines(from, to);
		return spot?.hash === hash ? spot : null;
	}
	/** The same passage when a formatter gave it another number of lines. */
	reformatted(folded: string): Spot | null {
		if (this.lang === "binary" || !folded) return null;
		const count = this.starts.length;
		let steps = 0;
		for (let from = 1; from <= count; from++) {
			if (!folded.startsWith(this.folded(from, from).slice(0, 8).trimEnd())) continue;
			for (let to = from; to <= count; to++) {
				steps += to - from + 1;
				if (steps > PATIENCE) return null;
				const text = this.folded(from, to);
				if (text === folded) return { hash: sha(text), lines: [from, to] };
				if (text.length > folded.length + 2) break;
			}
		}
		return null;
	}

	#line(offset: number) {
		let low = 0;
		let high = this.starts.length;
		while (high - low > 1) {
			const middle = (low + high) >> 1;
			if (this.starts[middle]! <= offset) low = middle;
			else high = middle;
		}
		return low + 1;
	}
}

/** Text in any encoding: what isn't UTF-8 is read byte by byte, so that every change still shows. */
function decode(data: Buffer): string {
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(data);
	} catch {
		text = data.toString("latin1");
	}
	return text.replaceAll("\r\n", "\n");
}
