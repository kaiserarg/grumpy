// Finds what a file defines, and where: "Class.method", "config.port", "Heading > Subheading".
// A careful reader of brackets and keywords, not a compiler: it knows enough of each language to see where a
// definition starts and ends, and leaves out what it isn't sure of.

import { braces } from "./braces.ts";
import { json, markdown, toml, yaml } from "./data.ts";
import { javascript } from "./javascript.ts";
import { fold, type Lang, lex, type Tokens } from "./lex.ts";
import { python, ruby, shell } from "./scripts.ts";

/** One definition. A name can have several: overloads, a getter and its setter, the two sides of an #ifdef. */
export type Span = { name: string; from: number; to: number; head?: number };
/**
 * Takes a definition, and says no when there are already too many to be worth keeping. `head` is where the signature
 * of a function or a class ends, for the languages where we know.
 */
export type Found = (name: string, from: number, to: number, head?: number) => void;

const LANGS: Record<string, Lang | "json"> = {};
for (const [lang, extensions] of Object.entries({
	js: "js mjs cjs jsx ts mts cts tsx",
	python: "py pyi pyw",
	go: "go",
	rust: "rs",
	java: "java",
	kotlin: "kt kts",
	csharp: "cs",
	c: "c h cc cpp cxx hh hpp hxx inl ipp cu cuh m mm metal",
	ruby: "rb rake gemspec",
	php: "php phtml",
	shell: "sh bash zsh ksh",
	markdown: "md mdx markdown",
	json: "json jsonc json5 webmanifest",
	toml: "toml",
	yaml: "yaml yml",
}))
	for (const extension of extensions.split(" ")) LANGS[extension] = lang as Lang;
const NAMES: Record<string, Lang> = { Rakefile: "ruby", Gemfile: "ruby", "Cargo.lock": "toml" };

const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const extension = (path: string) => /\.([^.]+)$/.exec(base(path))?.[1]?.toLowerCase() ?? "";

/** What a file is written in, by its name, and by its first line when the name has no extension. */
export function language(path: string, text = ""): Lang | "json" {
	const known = NAMES[base(path)] ?? LANGS[extension(path)];
	if (known) return known;
	const shebang = /^#!.*?\b(python|ruby|node|deno|bun|php|bash|zsh|ksh|dash|sh)[\d.]*\b/.exec(
		text.slice(0, 200),
	);
	if (!shebang) return "text";
	const program = shebang[1]!;
	if (program === "python" || program === "ruby" || program === "php") return program;
	return /^(node|deno|bun)$/.test(program) ? "js" : "shell";
}

/** Data has no definitions to follow from file to file: "version" in one manifest isn't "version" in another. */
export const isData = (lang: Lang | "json") => /^(json|toml|yaml|markdown|text)$/.test(lang);

export function scan(path: string, text: string): { lang: Lang | "json"; tokens: Tokens } {
	const lang = language(path, text);
	const suffix = extension(path);
	// These are read line by line.
	if (lang === "markdown" || lang === "yaml" || lang === "text") return { lang, tokens: uncut(lang, text) };
	const typed = /^(ts|mts|cts)$/.test(suffix);
	return {
		lang,
		tokens: lex(text, lang === "json" ? "js" : lang, lang === "js" && !typed, suffix === "tsx"),
	};
}

const uncut = (lang: Lang, text: string): Tokens => ({
	text,
	lang,
	kind: [],
	start: [],
	end: [],
	pair: [],
	breaks: [],
	inTag: new Set(),
});

/** Beyond this a file is generated, and nobody will name what is in it. */
const MOST = 20_000;

export function symbols(lang: Lang | "json", tokens: Tokens): Map<string, Span[]> {
	const found = new Map<string, Span[]>();
	const add: Found = (name, from, to, head) => {
		if (!name || name.length > 300 || to <= from) return;
		const same = found.get(name);
		if (!same) {
			if (found.size < MOST) found.set(name, [{ name, from, to, ...(head && { head }) }]);
			// The same definition can be reached twice, or lie inside one of the same name. Those come right after.
		} else if (!same.slice(-4).some((s) => s.from <= from && s.to >= to))
			same.push({ name, from, to, ...(head && { head }) });
	};
	switch (lang) {
		case "js":
			javascript(tokens, add);
			break;
		case "python":
			python(tokens, add);
			break;
		case "ruby":
			ruby(tokens, add);
			break;
		case "shell":
			shell(tokens, add);
			break;
		case "json":
			json(tokens, add);
			break;
		case "toml":
			toml(tokens, add);
			break;
		case "yaml":
			yaml(tokens.text, add);
			break;
		case "markdown":
			markdown(tokens.text, add);
			break;
		case "text":
			break;
		default:
			braces(tokens, add);
	}
	return found;
}

/** What is hashed for a symbol: all its definitions, in the order they stand. */
export const definition = (tokens: Tokens, spans: Span[], quotes: boolean) =>
	spans.map((s) => fold(tokens, s.from, s.to, quotes)).join("\n");

/** "Foo::bar()", "Foo#bar" and "Foo->bar" are how other languages write Foo.bar. */
const plain = (name: string) =>
	name
		.trim()
		.replace(/\(\)$/, "")
		.replace(/::|->|#/g, ".");
const slug = (name: string) =>
	name
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s_-]/gu, "")
		.trim()
		.replace(/\s/g, "-");

/**
 * The names a person may mean by `asked`: the exact one, or every one that ends with it. More than one means
 * they have to choose.
 */
export function resolve(names: Iterable<string>, asked: string, lang: Lang | "json"): string[] {
	const all = [...names];
	if (all.includes(asked)) return [asked];
	if (lang === "markdown") {
		const wanted = slug(asked);
		const parts = (name: string) => name.split(" > ").map(slug).join(" > ");
		const path = asked.split(" > ").map(slug).join(" > ");
		return all.filter((n) => {
			const p = parts(n);
			return p === path || p.endsWith(` > ${path}`) || (wanted !== "" && p.split(" > ").at(-1) === wanted);
		});
	}
	const wanted = plain(asked);
	if (!wanted) return [];
	if (all.includes(wanted)) return [wanted];
	return all.filter((n) => n.endsWith(`.${wanted}`));
}

/** Names that look like a mistyped one, nearest first. */
export function near(names: Iterable<string>, asked: string): string[] {
	const wanted = plain(asked).toLowerCase();
	const last = wanted.split(".").at(-1)!.slice(0, 60);
	const scored: [number, string][] = [];
	for (const name of names) {
		const tail = name
			.toLowerCase()
			.split(/\.| > /)
			.at(-1)!
			.slice(0, 60);
		const far = Math.min(
			distance(tail, last),
			last.length > 2 && (tail.includes(last) || (tail.length > 2 && last.includes(tail))) ? 1.5 : 99,
		);
		if (far <= Math.max(1, last.length / 3)) scored.push([far, name]);
	}
	return scored
		.sort((a, b) => a[0] - b[0] || a[1].length - b[1].length)
		.slice(0, 4)
		.map(([, name]) => name);
}

/** Letters to add, drop, change or swap to get from one word to the other. */
function distance(a: string, b: string): number {
	const rows = [Array.from({ length: b.length + 1 }, (_, i) => i)];
	for (let i = 1; i <= a.length; i++) {
		const row = [i];
		const last = rows[i - 1]!;
		for (let j = 1; j <= b.length; j++) {
			row[j] = Math.min(last[j]! + 1, row[j - 1]! + 1, last[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
				row[j] = Math.min(row[j]!, rows[i - 2]![j - 2]! + 1);
		}
		rows.push(row);
	}
	return rows[a.length]![b.length]!;
}
