// Cuts source code into words, strings, comments and marks, and pairs its brackets. It never fails: on code
// it doesn't understand it gives a rougher cut, and every character still belongs to one token or to a gap.

export type Lang =
	| "js"
	| "python"
	| "go"
	| "rust"
	| "java"
	| "kotlin"
	| "csharp"
	| "c"
	| "ruby"
	| "php"
	| "shell"
	| "toml"
	| "yaml"
	| "markdown"
	| "text";

export const WORD = 0;
export const STRING = 1;
export const COMMENT = 2;
export const MARK = 3;
/** A preprocessor line, with its continuations. */
export const LINE = 4;
/** Prose between tags: JSX children, or HTML around PHP. */
export const PROSE = 5;

/** Tokens as columns, because a big repository has millions of them. */
export type Tokens = {
	text: string;
	lang: Lang;
	kind: number[];
	start: number[];
	end: number[];
	/** For an opening bracket the token that closes it, and the other way round. -1 when it has none. */
	pair: number[];
	/** Whether a line break comes before it. */
	breaks: boolean[];
	/** The "{" of code inside a tag, which opens neither a block nor an object. */
	inTag: Set<number>;
};

type Mode = {
	type: "code" | "text" | "tag" | "prose";
	close?: string;
	open?: string;
	raw?: boolean;
	depth: number;
};

const isSpace = (c: number) => c === 32 || (c >= 9 && c <= 13) || c === 160 || c === 0xfeff;
const isDigit = (c: number) => c >= 48 && c <= 57;
export const isWord = (c: number) =>
	(c >= 97 && c <= 122) ||
	(c >= 65 && c <= 90) ||
	isDigit(c) ||
	c === 95 ||
	(c > 127 && c !== 160 && c !== 0xfeff);
const REGEX_AFTER = new Set(
	"return typeof case in of do else void delete throw new instanceof yield await default extends if elsif unless when and or not while until then puts".split(
		" ",
	),
);
const SHELL_ENDS = new Set([..." \t\r\n;&|(){}<>\"'`$"].map((c) => c.charCodeAt(0)));
const CLOSES: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

export function lex(text: string, lang: Lang, jsx = false, generic = false): Tokens {
	const kind: number[] = [];
	const start: number[] = [];
	const end: number[] = [];
	const pair: number[] = [];
	const breaks: boolean[] = [];
	const inTag = new Set<number>();
	const size = text.length;
	let i = 0;
	let broke = false;
	/** Open brackets, by token. */
	let open: number[] = [];
	/** Brackets open at each #if, to start its other branches from the same place. */
	const branches: number[][] = [];
	/** Heredocs announced on this line: they start on the next one. */
	let heredocs: { tag: string; indented: boolean }[] = [];
	/** What to go back to when the bracket of an embedded expression closes. */
	const modes: (Mode & { at: number })[] = [];

	const push = (k: number, from: number, to: number) => {
		kind.push(k);
		start.push(from);
		end.push(to);
		pair.push(-1);
		breaks.push(broke);
		broke = false;
		i = to;
	};
	const openMark = (from: number, to: number) => {
		open.push(kind.length);
		push(MARK, from, to);
	};
	const join = (opener: number, closer: number) => {
		pair[opener] = closer;
		pair[closer] = opener;
	};
	const closeMark = (from: number) => {
		const wants = CLOSES[text[from]!]!;
		const me = kind.length;
		push(MARK, from, from + 1);
		for (let k = open.length - 1; k >= 0; k--) {
			const has = text[end[open[k]!]! - 1]!;
			if (has === wants) {
				// Whatever was left open inside ends here too.
				for (const lost of open.splice(k + 1)) pair[lost] = me;
				join(open.pop()!, me);
				return;
			}
			// A stray ")" doesn't end a block: "case x) ..." in a shell has no opening one.
			if (has === "{") return;
		}
	};
	const last = () => {
		let k = kind.length - 1;
		while (k >= 0 && kind[k] === COMMENT) k--;
		return k;
	};
	/** Whether a value can start here, so that "/" opens a regular expression and "<" a tag. */
	const valueNext = () => {
		const k = last();
		if (k < 0) return true;
		if (kind[k] === STRING || kind[k] === PROSE) return false;
		if (kind[k] === WORD) {
			const word = text.slice(start[k]!, end[k]!);
			return REGEX_AFTER.has(word) && text[start[k]! - 1] !== ".";
		}
		const c = text[end[k]! - 1]!;
		if (c === "}") return broke;
		if (c === "]") return false;
		if (c === ")") {
			const before = pair[k]! - 1;
			return before >= 0 && /^(if|while|for|with)$/.test(text.slice(start[before]!, end[before]!));
		}
		if ((c === "+" || c === "-") && text[end[k]! - 2] === c) return false;
		return true;
	};
	const lineEnd = (from: number) => {
		const at = text.indexOf("\n", from);
		return at < 0 ? size : at;
	};
	/** The end of a quoted string, or -1 when it isn't one. */
	const quoted = (from: number, quote: string, lines: boolean, escapes = true) => {
		for (let k = from; k < size; k++) {
			const c = text[k];
			if (c === "\\" && escapes) k++;
			else if (c === quote) return k + 1;
			else if (c === "\n" && !lines) return -1;
		}
		return -1;
	};
	const until = (needle: string, from: number) => {
		const at = text.indexOf(needle, from);
		return at < 0 ? size : at + needle.length;
	};

	/** Text with code embedded in it: goes on until it closes, or until an expression opens. */
	const embedded = (from: number, mode: Mode) => {
		const { close = "", open: opener = "", raw } = mode;
		let k = i;
		while (k < size) {
			if (!raw && text[k] === "\\") {
				k += 2;
				continue;
			}
			if (text.startsWith(close, k)) {
				// The last quotes count: """"a"""" ends with one that belongs to the text.
				let to = k + close.length;
				while (close.length > 2 && text[to] === close[0]) to++;
				push(STRING, from, to);
				return;
			}
			if (text.startsWith(opener, k)) {
				if (lang === "csharp" && text[k + 1] === "{") {
					k += 2;
					continue;
				}
				if (k > from) push(STRING, from, k);
				modes.push({ ...mode, at: open.length });
				openMark(k, k + opener.length);
				return;
			}
			k++;
		}
		push(STRING, from, size);
	};
	const startText = (from: number, quotes: number, mode: Omit<Mode, "type" | "depth">) => {
		i = from + quotes;
		embedded(from, { ...mode, type: "text", depth: 0 });
	};

	/** JSX: inside "<...>", then what is between tags. Returns when an expression opens, or when it ends. */
	const tag = (mode: Mode) => {
		while (i < size) {
			const c = text.charCodeAt(i);
			if (isSpace(c)) {
				if (c === 10) broke = true;
				i++;
			} else if (text[i] === '"' || text[i] === "'") {
				const to = quoted(i + 1, text[i]!, true, false);
				push(to < 0 ? MARK : STRING, i, to < 0 ? i + 1 : to);
			} else if (text[i] === "{") {
				modes.push({ ...mode, type: "tag", at: open.length });
				inTag.add(kind.length);
				openMark(i, i + 1);
				return;
			} else if (text[i] === "/" && text[i + 1] === ">") {
				push(MARK, i, i + 2);
				mode.depth--;
				return mode.depth > 0 ? prose(mode) : undefined;
			} else if (text[i] === ">") {
				push(MARK, i, i + 1);
				return mode.depth > 0 ? prose(mode) : undefined;
			} else if (isWord(c)) {
				let k = i + 1;
				while (k < size && (isWord(text.charCodeAt(k)) || text[k] === "-")) k++;
				push(WORD, i, k);
			} else push(MARK, i, i + 1);
		}
	};
	const prose = (mode: Mode): void => {
		let k = i;
		while (k < size && text[k] !== "<" && text[k] !== "{") k++;
		if (k > i) push(PROSE, i, k);
		if (k >= size) return;
		if (text[k] === "{") {
			modes.push({ ...mode, type: "prose", at: open.length });
			inTag.add(kind.length);
			openMark(k, k + 1);
			return;
		}
		const closing = text[k + 1] === "/";
		mode.depth += closing ? -1 : 1;
		push(MARK, k, k + (closing ? 2 : 1));
		// A loop, not a call per tag: a page can have thousands side by side.
		pendingTag = mode;
	};
	let pendingTag: Mode | undefined;

	const html = () => {
		const at = text.slice(i).search(/<\?(php\b|=)/i);
		const to = at < 0 ? size : i + at;
		if (to > i) push(PROSE, i, to);
		if (to < size) push(MARK, to, to + (text[to + 2] === "=" ? 3 : 5));
	};

	if (lang === "php") html();
	if (text.startsWith("#!")) push(COMMENT, 0, lineEnd(0));

	while (i < size) {
		if (pendingTag) {
			const mode: Mode = pendingTag;
			pendingTag = undefined;
			tag(mode);
			continue;
		}
		const c = text.charCodeAt(i);
		if (c === 10) {
			broke = true;
			i++;
			for (const { tag: name, indented } of heredocs) {
				const from = i;
				let to = size;
				for (let line = i; line < size; line = lineEnd(line) + 1) {
					const body = text.slice(line, lineEnd(line));
					const word = indented ? body.trimStart() : body;
					if (
						word === name ||
						(lang === "php" && word.startsWith(name) && !isWord(word.charCodeAt(name.length)))
					) {
						to = line + (body.length - word.length) + name.length;
						break;
					}
				}
				push(STRING, from, to);
			}
			if (heredocs.length) {
				heredocs = [];
				broke = true;
			}
			if (lang === "ruby" && text.startsWith("=begin", i)) {
				const at = text.indexOf("\n=end", i);
				push(COMMENT, i, at < 0 ? size : lineEnd(at + 1));
			}
			if (lang === "ruby" && text.startsWith("__END__\n", i)) push(COMMENT, i, size);
			continue;
		}
		if (isSpace(c)) {
			i++;
			continue;
		}
		const ch = text[i]!;
		const next = text[i + 1];

		// Comments
		if (ch === "/" && next === "/" && lang !== "python" && lang !== "ruby" && lang !== "shell") {
			let to = lineEnd(i);
			if (lang === "php") {
				const tagEnd = text.indexOf("?>", i);
				if (tagEnd >= 0 && tagEnd < to) to = tagEnd;
			}
			push(COMMENT, i, to);
			continue;
		}
		if (ch === "/" && next === "*" && lang !== "python" && lang !== "ruby" && lang !== "shell") {
			if (lang !== "rust" && lang !== "kotlin") {
				push(COMMENT, i, until("*/", i + 2));
				continue;
			}
			let depth = 1;
			let k = i + 2;
			while (k < size && depth) {
				if (text[k] === "*" && text[k + 1] === "/") {
					depth--;
					k += 2;
				} else if (text[k] === "/" && text[k + 1] === "*") {
					depth++;
					k += 2;
				} else k++;
			}
			push(COMMENT, i, k);
			continue;
		}
		if (ch === "#") {
			if (lang === "python" || lang === "ruby" || lang === "toml" || (lang === "php" && next !== "[")) {
				push(COMMENT, i, lineEnd(i));
				continue;
			}
			if (lang === "shell") {
				const before = text[i - 1];
				if (before === undefined || /[\s;(&|]/.test(before)) push(COMMENT, i, lineEnd(i));
				else push(WORD, i, i + 1);
				continue;
			}
			if ((lang === "c" || lang === "csharp") && (broke || !kind.length)) {
				let to = lineEnd(i);
				while (to < size && text[to - 1] === "\\") to = lineEnd(to + 1);
				const name = /^#\s*(\w+)/.exec(text.slice(i, i + 40))?.[1] ?? "";
				// A comment that starts on the line can go on past it.
				const comment = text.slice(i, to).lastIndexOf("/*");
				if (comment >= 0 && !text.slice(i + comment, to).includes("*/")) to = i + comment;
				if (name.startsWith("if")) branches.push([...open]);
				else if (name.startsWith("el") && branches.length) {
					const before = branches.at(-1)!;
					for (const lost of open.slice(before.length)) pair[lost] = kind.length;
					open = [...before];
				} else if (name === "endif") branches.pop();
				push(LINE, i, to);
				continue;
			}
		}

		// Strings
		if (ch === '"' || ch === "'" || ch === "`") {
			const triple = ch !== "`" && next === ch && text[i + 2] === ch;
			let to = -1;
			if (
				triple &&
				(lang === "python" || lang === "toml" || (ch === '"' && /^(java|kotlin|csharp)$/.test(lang)))
			) {
				let quotes = 3;
				while (lang === "csharp" && text[i + quotes] === ch) quotes++;
				if (lang === "kotlin") {
					startText(i, 3, { close: '"""', open: "${", raw: true });
					continue;
				}
				to = i + quotes;
				const mark = ch.repeat(quotes);
				while (to < size && !text.startsWith(mark, to)) to += text[to] === "\\" && lang !== "csharp" ? 2 : 1;
				to = Math.min(size, to + quotes);
			} else if (ch === "`") {
				if (lang === "js") {
					startText(i, 1, { close: "`", open: "${" });
					continue;
				}
				if (lang === "kotlin") {
					to = quoted(i + 1, "`", false, false);
					if (to > 0) {
						push(WORD, i, to);
						continue;
					}
				} else if (lang === "go") to = until("`", i + 1);
				else to = quoted(i + 1, "`", lang === "shell" || lang === "ruby");
			} else if (ch === '"' && lang === "kotlin") {
				if (quoted(i + 1, '"', false) > 0 || text.slice(i, lineEnd(i)).includes("${")) {
					startText(i, 1, { close: '"', open: "${" });
					continue;
				}
			} else if (ch === '"' && lang === "ruby") {
				startText(i, 1, { close: '"', open: "#{" });
				continue;
			} else if (ch === '"' && lang === "shell") {
				startText(i, 1, { close: '"', open: "$(" });
				continue;
			} else if (lang === "rust" && ch === "'") {
				// 'a' is a character, 'a a lifetime.
				const char = /^'(\\(u\{[^}]*\}|x..|.)|[^\\'\n][\udc00-\udfff]?)'/.exec(text.slice(i, i + 14));
				if (char) to = i + char[0].length;
			} else if (lang === "shell") to = quoted(i + 1, ch, true, text[i - 1] === "$");
			else if (lang === "toml" && ch === "'") to = quoted(i + 1, ch, false, false);
			else to = quoted(i + 1, ch, lang === "rust" || lang === "php" || lang === "ruby");
			if (to < 0) push(MARK, i, i + 1);
			else push(STRING, i, to);
			continue;
		}
		if (lang === "csharp" && (ch === "$" || ch === "@")) {
			const lead = /^(?:\$+@?|@\$?)(?="+)/.exec(text.slice(i, i + 8))?.[0];
			if (lead) {
				const at = i + lead.length;
				if (text.startsWith('"""', at)) {
					let quotes = 3;
					while (text[at + quotes] === '"') quotes++;
					push(STRING, i, until('"'.repeat(quotes), at + quotes));
				} else if (lead.includes("@")) {
					let to = at + 1;
					while (to < size && (text[to] !== '"' || text[to + 1] === '"')) to += text[to] === '"' ? 2 : 1;
					push(STRING, i, Math.min(size, to + 1));
				} else startText(i, lead.length + 1, { close: '"', open: "{" });
				continue;
			}
		}
		if (lang === "ruby") {
			// $" and $' are variables.
			if (ch === "$" && next && /["'`/!@&+~=\\,;.<>:?$*]/.test(next)) {
				push(WORD, i, i + 2);
				continue;
			}
			if (ch === "%" && valueNext()) {
				const lit = /^%[qQwWiIrsx]?([([{<|!/])/.exec(text.slice(i, i + 3));
				if (lit) {
					const opens = lit[1]!;
					const closes = { "(": ")", "[": "]", "{": "}", "<": ">" }[opens] ?? opens;
					let k = i + lit[0].length;
					for (let depth = 1; k < size && depth; k++) {
						if (text[k] === "\\") k++;
						else if (text[k] === closes) depth--;
						else if (text[k] === opens) depth++;
					}
					push(STRING, i, Math.min(k, size));
					continue;
				}
			}
			if (
				ch === "?" &&
				next &&
				isWord(next.charCodeAt(0)) &&
				!isWord(text.charCodeAt(i + 2)) &&
				valueNext()
			) {
				push(STRING, i, i + 2);
				continue;
			}
		}
		if (ch === "<" && next === "<" && (lang === "ruby" || lang === "shell" || lang === "php")) {
			const doc = /^<<(?:<[ \t]*|[~-]?[ \t]*)(["'`]?)([A-Za-z_]\w*)\1/.exec(text.slice(i, i + 80));
			const here =
				doc &&
				(lang === "php" ? doc[0].startsWith("<<<") : !doc[0].startsWith("<<<")) &&
				(lang !== "ruby" ||
					(!/\s/.test(doc[0]) &&
						(/[~-]/.test(doc[0]) || /^[A-Z]/.test(doc[2]!)) &&
						!isWord(text.charCodeAt(i - 1))));
			if (here) {
				heredocs.push({ tag: doc[2]!, indented: lang === "php" || /[~-]/.test(doc[0]) });
				push(STRING, i, i + doc[0].length);
				continue;
			}
		}
		if (ch === "/" && (lang === "js" || lang === "ruby")) {
			const k = last();
			const argument =
				lang === "ruby" &&
				k >= 0 &&
				kind[k] === WORD &&
				isSpace(text.charCodeAt(i - 1)) &&
				!/[\s=]/.test(next ?? " ") &&
				text.slice(start[k]!, end[k]!) !== "def";
			if (valueNext() || argument) {
				let set = false;
				let to = -1;
				// In Ruby one can go over several lines.
				for (let m = i + 1; m < size && (text[m] !== "\n" || (lang === "ruby" && !argument)); m++) {
					if (text[m] === "\\") m++;
					else if (text[m] === "[") set = true;
					else if (text[m] === "]") set = false;
					else if (text[m] === "/" && !set) {
						to = m + 1;
						break;
					}
				}
				if (to > 0) {
					while (isWord(text.charCodeAt(to))) to++;
					push(STRING, i, to);
					continue;
				}
			}
		}
		if (ch === "<" && jsx && next && (next === ">" || /[A-Za-z_$]/.test(next)) && valueNext()) {
			// In .tsx, "<T,>(x: T) => x" and "<T extends U>" are functions, not tags.
			const typed = generic && /^<\s*(const\s+)?[\w$]+\s*(,|=|extends\s)/.test(text.slice(i, i + 80));
			if (!typed) {
				push(MARK, i, i + 1);
				pendingTag = { type: "tag", depth: 1 };
				continue;
			}
		}
		if (lang === "php" && ch === "?" && next === ">") {
			push(MARK, i, i + 2);
			html();
			continue;
		}

		// Words
		if (lang === "shell") {
			if (ch === "$" && next === "{") {
				let k = i + 2;
				for (let depth = 1; k < size && depth; k++) {
					if (text[k] === "\\") k++;
					else if (text[k] === "{") depth++;
					else if (text[k] === "}") depth--;
				}
				push(WORD, i, Math.min(k, size));
				continue;
			}
			if (ch === "\\" && next !== "\n") {
				push(WORD, i, Math.min(size, i + 2));
				continue;
			}
			if (ch === "\\" || !SHELL_ENDS.has(c)) {
				if (ch === "\\") {
					i += 2;
					continue;
				}
				let k = i + 1;
				while (k < size && text[k] !== "\\" && !SHELL_ENDS.has(text.charCodeAt(k))) k++;
				push(WORD, i, k);
				continue;
			}
		}
		if (ch === "\\" && next === "\n" && (lang === "python" || lang === "c" || lang === "ruby")) {
			i += 2;
			continue;
		}
		const sigil =
			(ch === "$" && /^(js|php|java|kotlin|ruby)$/.test(lang)) ||
			(ch === "#" && lang === "js") ||
			(ch === "@" && (lang === "ruby" || lang === "csharp"));
		if (isWord(c) || (sigil && next && (isWord(next.charCodeAt(0)) || next === "$" || next === "@"))) {
			let k = i + 1;
			const dollar = lang === "js" || lang === "java" || lang === "php";
			while (
				k < size &&
				(isWord(text.charCodeAt(k)) ||
					(dollar && text[k] === "$") ||
					(sigil && text[k] === "@") ||
					// 1'000'000
					(lang === "c" && isDigit(c) && text[k] === "'" && isWord(text.charCodeAt(k + 1))))
			)
				k++;
			if (lang === "ruby" && (text[k] === "?" || text[k] === "!") && text[k + 1] !== "=") k++;
			if (
				lang === "ruby" &&
				(text[k] === "?" || text[k] === "!") &&
				text[k + 1] === "=" &&
				text[k + 2] === "="
			)
				k++;
			if (lang === "rust" && (text[k] === '"' || text[k] === "#")) {
				const raw = /^(?:b|c)?r(#*)"/.exec(text.slice(i, i + 40));
				if (raw) {
					push(STRING, i, until(`"${raw[1]}`, i + raw[0].length));
					continue;
				}
			}
			if (lang === "c" && text[k] === '"' && text[k - 1] === "R") {
				const raw = /^\w*R"([^()\\\s]{0,16})\(/.exec(text.slice(i, i + 30));
				if (raw) {
					push(STRING, i, until(`)${raw[1]}"`, i + raw[0].length));
					continue;
				}
			}
			push(WORD, i, k);
			continue;
		}

		// Marks
		if (ch === "(" || ch === "[" || ch === "{") {
			openMark(i, i + 1);
			continue;
		}
		if (ch === ")" || ch === "]" || ch === "}") {
			closeMark(i);
			const mode = modes.at(-1);
			if (mode && open.length <= mode.at) {
				modes.pop();
				if (mode.type === "text") embedded(i, mode);
				else if (mode.type === "tag") pendingTag = mode;
				else prose(mode);
			}
			continue;
		}
		push(MARK, i, i + 1);
	}
	for (const lost of open) pair[lost] = kind.length;
	return { text, lang, kind, start, end, pair, breaks, inTag };
}

const OPERATORS = new Set([..."+-&|<>=*/!?.:%^"]);
/** Languages where a comma before ")" means something: (x,) is a tuple. */
const TUPLES = new Set<Lang>(["python", "rust"]);

/**
 * The text between two offsets with whitespace folded: what a formatter changes disappears, what a program
 * would notice stays. Space inside strings is kept, and in Python the nesting is kept, though not its width.
 * With `quotes`, 'a' and "a" are the same where the language makes no difference.
 */
export function fold(tokens: Tokens, from: number, to: number, quotes = false): string {
	const { text, lang, kind, start, end, pair, breaks } = tokens;
	if (lang === "text" || lang === "markdown") return text.slice(from, to).replace(/\s+/g, " ").trim();
	if (lang === "yaml") return foldLines(text.slice(from, to));
	let low = 0;
	let high = kind.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		if (end[middle]! <= from) low = middle + 1;
		else high = middle;
	}
	const first = low;
	const out: string[] = [];
	let before = "";
	let inside = 0;
	const indents: number[] = [];
	for (let k = first; k < kind.length && start[k]! < to; k++) {
		const cut = start[k]! < from || end[k]! > to;
		let piece = cut
			? text.slice(Math.max(from, start[k]!), Math.min(to, end[k]!))
			: text.slice(start[k]!, end[k]!);
		const what = kind[k]!;
		if (what === MARK && piece === ",") {
			let after = k + 1;
			while (after < kind.length && kind[after] === COMMENT) after++;
			const closer = after < kind.length && end[after]! <= to ? text[start[after]!] : "";
			if (closer === "]" || closer === "}" || (closer === ")" && !TUPLES.has(lang))) continue;
		}
		if (what === COMMENT || what === LINE) piece = piece.replace(/\s+/g, " ").trim();
		if (what === STRING && quotes && (lang === "js" || lang === "python"))
			piece = piece.replace(/^(\w*)'([^'"]*)'$/, '$1"$2"');
		if (what === PROSE) piece = piece.replace(/^\s*\n\s*|\s*\n\s*$/g, "").replace(/\s+/g, " ");
		if (!piece) continue;
		if (lang === "python" && inside === 0 && (breaks[k] || k === first)) {
			if (out.length) out.push("\n");
			// A comment may stand at any depth, so it doesn't decide one.
			if (what !== COMMENT) {
				let width = 0;
				for (let at = start[k]! - 1; at >= 0 && (text[at] === " " || text[at] === "\t"); at--)
					width += text[at] === "\t" ? 8 : 1;
				while (indents.length && indents.at(-1)! > width) indents.pop();
				if (indents.at(-1) !== width) indents.push(width);
				if (indents.length > 1) out.push(`${indents.length - 1}:`);
			}
		} else if (out.length && (start[k]! > end[k - 1]! || k === first)) {
			const a = before.charCodeAt(before.length - 1);
			const b = piece.charCodeAt(0);
			if ((isWord(a) && isWord(b)) || (OPERATORS.has(before.at(-1)!) && OPERATORS.has(piece[0]!)))
				out.push(" ");
			else if (lang === "shell") out.push(" ");
		}
		if (what === MARK && pair[k]! >= 0) {
			if (pair[k]! > k) inside++;
			else if (inside) inside--;
		}
		out.push(piece);
		if ((what === COMMENT && !piece.endsWith("*/")) || what === LINE) out.push("\n");
		before = piece;
	}
	return out.join("");
}

/** YAML: nesting is meaning, blank lines and trailing space aren't. */
function foldLines(text: string): string {
	const indents: number[] = [];
	const out: string[] = [];
	for (const line of text.split("\n")) {
		const body = line.trim();
		if (!body) continue;
		// The first line may be cut out of the middle of a deeper one.
		const width = out.length ? line.length - line.trimStart().length : 0;
		if (!body.startsWith("#")) {
			while (indents.length && indents.at(-1)! > width) indents.pop();
			if (indents.at(-1) !== width) indents.push(width);
		}
		out.push(`${Math.max(0, indents.length - 1)}:${body}`);
	}
	return out.join("\n");
}
