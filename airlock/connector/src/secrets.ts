import type { Output, Plan, Preview } from "../../src/gate/messages.ts";
import type { Operation } from "../../src/gate/operations.ts";

/**
 * Hides secrets before anything leaves the server. Best effort: it knows common formats and names, which
 * docs/secrets.md lists. When in doubt it hides too much. Every step takes time in proportion to the text,
 * because an attacker can choose what is in a log.
 */

type Kind = keyof typeof LABELS;
type Span = { start: number; end: number; kind: Kind };
const LABELS = {
	aws: "an AWS key",
	privateKey: "a private key",
	password: "a password",
	secret: "a secret",
	token: "an access token",
	jwt: "a signed token",
	hash: "a password hash",
	cookie: "a cookie",
};

const marker = (kind: Kind, number?: number) =>
	`[hidden${number ? ` ${number}` : ""}: looks like ${LABELS[kind]}]`;
const MARKER = `\\[hidden(?: \\d{1,6})?: looks like (?:${Object.values(LABELS).join("|")})\\]`;
const anyMarker = new RegExp(MARKER);
const wholeMarker = new RegExp(`^${MARKER}$`);
const markerHere = new RegExp(MARKER, "y");

/**
 * Whether text holds one of our own markers. An agent that read a file with a hidden secret and writes it
 * back would replace the secret with the marker, so such a change must be refused.
 */
export const hasMarker = (text: string) => anyMarker.test(text);

/** Formats that are recognized by themselves. None may start in the middle of a word. */
const TOKENS: [Kind, string][] = [
	["aws", "(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}(?![A-Za-z0-9])"],
	["token", "gh[pousr]_[A-Za-z0-9]{20,}"],
	["token", "github_pat_[A-Za-z0-9_]{20,}"],
	["token", "gl(?:pat|dt|rt|cbt|ptt|ft|soat|agent|oas)-[A-Za-z0-9_-]{20,}"],
	["token", "[sr]k_(?:live|test)_[A-Za-z0-9]{10,}"],
	["token", "whsec_[A-Za-z0-9+/=]{16,}"],
	["token", "xox[a-z]-[A-Za-z0-9-]{10,}"],
	["token", "xapp-[A-Za-z0-9-]{10,}"],
	["token", "sk-(?=[A-Za-z_-]{0,80}[0-9])[A-Za-z0-9_-]{16,}"],
	["token", "AIza[A-Za-z0-9_-]{30,}"],
	["token", "ya29\\.[A-Za-z0-9_-]{20,}"],
	["token", "npm_[A-Za-z0-9]{30,}"],
	["token", "pypi-[A-Za-z0-9_-]{40,}"],
	["token", "hf_[A-Za-z0-9]{30,}"],
	["token", "do[opr]_v1_[a-f0-9]{40,}"],
	["token", "shp(?:at|ca|pa|ss)_[A-Fa-f0-9]{30,}"],
	["token", "SG\\.[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{16,}"],
	["token", "alk_[A-Za-z0-9_-]{16,}"],
	["privateKey", "AGE-SECRET-KEY-1[A-Z0-9]{40,}"],
	// The header is limited, so that a long row of starts without a dot stays cheap.
	["jwt", "eyJ[A-Za-z0-9_-]{8,1000}\\.[A-Za-z0-9_-]{8,}(?:\\.[A-Za-z0-9_-]*){0,3}"],
];
const TOKEN = `(?<![A-Za-z0-9_])(?:${TOKENS.map(([, source]) => `(${source})`).join("|")})`;
const tokenPattern = new RegExp(TOKEN, "g");
/** For joined lines, where what follows a key may be the next line's own word. */
const joinedPattern = new RegExp(TOKEN.replace("(?![A-Za-z0-9])", ""), "g");
const tokenKind = (match: RegExpMatchArray) =>
	TOKENS[match.slice(1).findIndex((group) => group !== undefined)]?.[0] ?? "token";

/** Others with something before them that stays. The secret is the group. */
const AFTER: [Kind, RegExp][] = [
	[
		"aws",
		/(?<![A-Za-z0-9])A[KS]IA[A-Z0-9]{16}[\s,:;"'|]{1,10}([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+])/dg,
	],
	[
		"token",
		/\bbearer[ \t]{1,5}((?=[A-Za-z._~+/=-]{0,200}[0-9]|[^\s"']{20})[A-Za-z0-9._~+/=-]{8,})/dgi,
	],
	// Short options, in a shell's command. "$NAME" is only where it comes from.
	[
		"password",
		/\b(?:mysql|mariadb|mysqldump|mysqladmin|mariadb-admin|sshpass)[ \t][^\n|;&]{0,200}?(?<=[ \t])-p(?!\$[A-Z{]|\[hidden)([^\s"']+)/dg,
	],
	[
		"password",
		/\bredis-cli[ \t][^\n|;&]{0,200}?(?<=[ \t])-a[ \t]{0,3}(?!\$[A-Z{]|\[hidden)([^\s"']+)/dg,
	],
	[
		"password",
		/\bcurl[ \t][^\n|;&]{0,200}?(?<=[ \t])-u[ \t]{0,3}[^\s:"']{0,100}:(?!\$[A-Z{]|\[hidden)([^\s"']+)/dg,
	],
	["token", /hooks\.slack\.com\/(?:services|workflows)\/([A-Za-z0-9_/-]{10,})/dg],
	["token", /discord(?:app)?\.com\/api\/webhooks\/([A-Za-z0-9_/-]{10,})/dg],
	["token", /\bbot([0-9]{6,12}:[A-Za-z0-9_-]{30,})/dg],
	[
		"password",
		new RegExp(
			`\\blogin[ \\t]{1,5}[^\\s]{1,200}[ \\t]{1,5}password[ \\t]{1,5}(?!${MARKER})(\\S+)`,
			"dg",
		),
	],
	["password", /\bidentified[ \t]{1,5}by[ \t]{1,5}['"]([^'"\n]+)/dgi],
	["hash", /(\${1,2}(?:2[abxy]|5|6|y|7|apr1|argon2[a-z]{1,2})\${1,2}[^\s:"',]{20,})/dg],
];

const PASSWORD_NAME = /passw(?:or)?d|passphrase|passcode|pwd$|^requirepass$|^masterauth$/i;
const SECRET_NAME =
	/secret|token|credential|(?:^|[_.-])pass$|^_?auth$|[a-z]Pass$|(?:api|access|private|encryption|signing|master|app|auth|session|cookie|jwt|service|account|storage|shared|hash|license)[_.-]?key/i;
const HEADER_NAME = /^(?:(?:proxy-)?authorization|(?:set-)?cookie)$/i;
/** Names that talk about a secret without holding it. */
const ABOUT =
	/(?:count|limit|length|size|type|name|expires|expiry|expires_?in|ttl|path|file|policy|field|hint|_id|_at|_?url|endpoint)s?$|tokeniz|max_?tokens|[a-z]Id$/i;

function nameKind(name: string): Kind | null {
	if (ABOUT.test(name)) return null;
	if (PASSWORD_NAME.test(name)) return "password";
	return SECRET_NAME.test(name) ? "secret" : null;
}

/** A place to get it from, not the secret: `${NAME}`, but not `${NAME:-its default}`. */
const ELSEWHERE =
	/^(?:(?:Bearer |Basic )?\$\{[A-Za-z0-9_.()$ ]{1,80}\}|\$\{\{[^{}]*\}\}|\{\{[^{}]*\}\}|process\.env\.[A-Za-z0-9_]+)[,;]?$/i;
/**
 * The start of a value without quotes that is program code. Without this, agents could read little of a
 * program that handles passwords, and never write such a file back.
 */
const CODE = new RegExp(
	[
		// A type.
		"(?:string|number|boolean|unknown|any|str|bytes|String|Buffer|Uint8Array|CryptoKey)(?=[\\s,;)}|\\]>]|$)",
		// A call: readPassword(...), await db.find(...
		"(?:await |new |async )?[A-Za-z_$][A-Za-z0-9_$]{0,60}(?:\\??\\.[A-Za-z_$][A-Za-z0-9_$]{0,60}){0,5}\\((?:[^()]{0,200}\\)(?=[\\s,;).?!:\\]}]|$)|\\s*$)",
		"(?:async )?\\([^()]{0,200}\\) =>",
		// A field of something that programs usually call so.
		"(?:this|self|req|request|res|input|body|env|ctx|context|config|options|props|settings|params|args|row|user)\\??\\.[A-Za-z_$][A-Za-z0-9_$.?]{0,80}(?=[\\s,;)}]|$)",
		// A place in an SQL statement.
		"(?:\\?|\\$\\d{1,2}|%s)(?=[\\s,;)]|$)",
	]
		.map((source) => `^(?:${source})`)
		.join("|"),
);

function harmless(value: string, name: string, kind: Kind) {
	if (
		/^(?:true|false|null|nil|none|undefined|yes|no|string|text|[*x.•-]+|\[redacted\])?[,;]?$/i.test(
			value,
		)
	)
		return true;
	// "tokens: 1200" is a number of them, but a password can be all digits.
	if (/tokens$/i.test(name) && /^\d[\d.]{0,11}(?:[\s,;]|$)/.test(value)) return true;
	if (kind !== "password" && /^[\d.\s,[\]]{1,12}$/.test(value)) return true;
	if (/^(?:old)?pwd$/i.test(name) && value.startsWith("/")) return true;
	return ELSEWHERE.test(value);
}

const matchAt = (pattern: RegExp, text: string, at: number) => {
	pattern.lastIndex = at;
	return pattern.exec(text);
};
const lineEnd = (text: string, at: number) => {
	const end = text.indexOf("\n", at);
	if (end < 0) return text.length;
	return text[end - 1] === "\r" && end > at ? end - 1 : end;
};

/** Where a quoted value ends. Quotes inside it are escaped once more than the one that opened it. */
function closingQuote(text: string, from: number, end: number, quote: string, escapes: number) {
	let backslashes = 0;
	for (let i = from; i < end; i++) {
		if (text[i] === "\\") backslashes++;
		else {
			const closes = escapes ? backslashes <= escapes : backslashes % 2 === 0;
			if (text[i] === quote && closes) return i - (escapes ? backslashes : 0);
			backslashes = 0;
		}
	}
	return end;
}

const SEPARATOR = /\\{0,4}["'`]?\]?[ \t]{0,20}(?:=>|:=|={1,3}|:(?!:))[ \t]{0,20}/y;
const NAMED_VALUE =
	/\\{0,4}["']?[ \t]{0,20},?\s{0,80}\\{0,4}["']?value\\{0,4}["']?[ \t]{0,20}[:=][ \t]{0,20}/iy;
const BEFORE_QUOTE = /[ \t]{1,20}(?=['"])/y;
const FLAG_VALUE = /[ \t]{1,20}(?=[^\s-])/y;
/** define('NAME', 'value') */
const NEXT_ARGUMENT = /["'][ \t]{0,20},[ \t]{0,20}(?=["'])/y;
/** A setting without a sign in between, alone on its line. */
const ALONE = /[ \t]{1,20}(?=[^\s]{1,500}[ \t]{0,20}(?:\r?\n|$))/y;
const OPENING = /(\\{0,4})("""|'''|["'`])/y;

/** Forms that say something only together with what is before the name. */
function unmarked(text: string, start: number, end: number, kind: Kind) {
	const before = text.slice(Math.max(0, start - 20), start);
	if (/\([ \t]{0,5}["']$/.test(before)) return matchAt(NEXT_ARGUMENT, text, end);
	const line = /(?:^|\n)[ \t]*((?:ENV|ARG)[ \t]+)?$/.exec(before);
	if (!line || (before.length === 20 && !before.includes("\n"))) return null;
	return line[1] || kind === "password" ? matchAt(ALONE, text, end) : null;
}

/** `password=...`, `"secret": "..."`, `--token ...` and the like. */
function findNamed(text: string, spans: Span[]) {
	const words = /[A-Za-z0-9_.-]+/g;
	let eol = -1;
	for (let word = words.exec(text); word; word = words.exec(text)) {
		const wordEnd = words.lastIndex;
		const name = word[0].slice(-100);
		const header = HEADER_NAME.test(name);
		const kind = header ? (/cookie/i.test(name) ? "cookie" : "token") : nameKind(name);
		if (!kind) continue;
		const separator =
			matchAt(SEPARATOR, text, wordEnd) ??
			matchAt(NAMED_VALUE, text, wordEnd) ??
			(kind === "password" ? matchAt(BEFORE_QUOTE, text, wordEnd) : null) ??
			(name.startsWith("--") ? matchAt(FLAG_VALUE, text, wordEnd) : null) ??
			unmarked(text, word.index, wordEnd, kind);
		if (!separator) continue;
		let start = wordEnd + separator[0].length;
		if (matchAt(markerHere, text, start)) continue;
		if (start > eol) eol = lineEnd(text, start);
		let end: number;
		const opening = matchAt(OPENING, text, start);
		if (opening) {
			const [whole, escapes = "", quote = ""] = opening;
			start += whole.length;
			if (quote.length === 3) {
				const close = text.indexOf(quote, start);
				end = close < 0 ? text.length : close;
			} else end = closingQuote(text, start, eol, quote, escapes.length);
			if (matchAt(markerHere, text, start)) continue;
		} else if (text[start] === "[") {
			const close = text.slice(start, start + 2000).indexOf("]");
			end = close < 0 ? eol : start + close + 1;
		} else if (text[start] === "{" && text[start + 1] !== "{") continue;
		else {
			// What is before the name on its line. A dot stands for more than fits.
			const near = text.slice(Math.max(0, word.index - 40), word.index);
			const newline = near.lastIndexOf("\n");
			const before = newline < 0 && word.index > 40 ? `.${near}` : near.slice(newline + 1);
			const query = /[?&]$/.test(before);
			if (/^[|>][+-]?\d?[ \t]*$/.test(text.slice(start, Math.min(eol, start + 10)))) {
				// A YAML block: the lines below that are further in.
				const indent = /^[ \t]*/.exec(before)?.[0].length ?? 0;
				start = Math.min(text.length, text.indexOf("\n", eol) + 1 || text.length);
				end = start;
				while (end < text.length) {
					const next = lineEnd(text, end);
					const line = text.slice(end, Math.min(next, end + indent + 1));
					if (/[^ \t]/.test(line)) break;
					end = Math.min(text.length, text.indexOf("\n", next) + 1 || text.length);
				}
				if (text[end - 1] === "\n" && end > start) end--;
			} else if (header) {
				const quote = text.slice(start, eol).search(/["'`]/);
				end = quote < 0 ? eol : start + quote;
			} else if (query) {
				const stop = text.slice(start, eol).search(/[&#\s"'<>]/);
				end = stop < 0 ? eol : start + stop;
			} else if (/^[ \t]*(?:- |export |set |ENV |ARG |#[ \t]*)?["']?$/.test(before)) {
				end = eol; // The whole line is this setting.
			} else {
				const stop = text.slice(start, eol).search(/[\s"'`]|,\s/);
				end = stop < 0 ? eol : start + stop;
			}
		}
		// Settings files have no space after the sign, and programs do.
		if (
			!opening &&
			/\s$/.test(separator[0]) &&
			CODE.test(text.slice(start, Math.min(eol, start + 1000)))
		)
			continue;
		if (end <= start || harmless(text.slice(start, end).trim(), name, kind)) continue;
		spans.push({ start, end, kind });
		words.lastIndex = end;
	}
}

/** Passwords in addresses: scheme://user:password@host. */
function findAddresses(text: string, spans: Span[]) {
	const space = /[\s"'<>`]/g;
	let gap = -1;
	for (let at = text.indexOf("://"); at >= 0; ) {
		const start = at + 3;
		const next = text.indexOf("://", start);
		if (gap < start) {
			space.lastIndex = start;
			gap = space.exec(text)?.index ?? text.length;
		}
		const stop = Math.min(gap, next < 0 ? text.length : next);
		at = next;
		const rest = text.slice(start, stop);
		const authority = rest.search(/[/?#]/);
		let sign = (authority < 0 ? rest : rest.slice(0, authority)).lastIndexOf("@");
		const colon = rest.indexOf(":");
		// A password with an unescaped slash, unless what follows the colon is a port.
		if (
			sign < 0 &&
			colon >= 0 &&
			colon < authority &&
			!/^\d{1,5}[/?#]/.test(rest.slice(colon + 1, colon + 8))
		)
			sign = rest.lastIndexOf("@");
		if (sign < 0) continue;
		if (colon >= 0 && colon < sign) {
			const value = rest.slice(colon + 1, sign);
			if (!harmless(value, "", "password"))
				spans.push({ start: start + colon + 1, end: start + sign, kind: "password" });
		} else if (/^[A-Za-z0-9_-]{20,}$/.test(rest.slice(0, sign)))
			spans.push({ start, end: start + sign, kind: "token" });
	}
}

/** What a log adds in front of a line: the time, or compose's "name  | ". */
const LINE_PREFIX =
	/[ \t]{0,40}(?:\d{4}-\d\d-\d\d[T ][\d:.,]{5,20}(?:Z|[+-]\d\d:?\d\d)?[ \t]{1,10})?/y;
const KEY_LINE =
	/^[ \t"'|]{0,20}(?:[A-Za-z0-9+/=]+|(?:Proc-Type|DEK-Info|Version|Comment|Hash): .{1,100})?["', \\]{0,5}$/;

/** Private key blocks, whole or cut off at either end. */
function findPrivateKeys(text: string, spans: Span[]) {
	if (!text.includes("-----")) {
		findKeyLines(text, spans);
		return;
	}
	const edges = /-----(BEGIN|END) (?:[A-Z0-9]{1,20} ){0,4}PRIVATE KEY(?: BLOCK)?-----/g;
	const found = [...text.matchAll(edges)];
	let covered = 0;
	found.forEach((edge, i) => {
		if (edge.index < covered) return;
		const edgeEnd = edge.index + edge[0].length;
		if (edge[1] === "BEGIN") {
			const next = found[i + 1];
			if (next?.[1] === "END" && next.index - edgeEnd < 20_000)
				covered = next.index + next[0].length;
			else covered = keyBody(text, edgeEnd, next?.index ?? text.length);
			spans.push({ start: edge.index, end: covered, kind: "privateKey" });
			return;
		}
		// Only the end is here: everything above it that looks like the inside of a key.
		let start = edge.index;
		while (start > covered && /[A-Za-z0-9+/=\\]/.test(text[start - 1] as string)) start--;
		while (start > covered) {
			const previous = text.lastIndexOf("\n", start - 2) + 1;
			const from = Math.max(previous, covered);
			if (start - from > 200) break;
			const line = withoutPrefix(text.slice(from, start).trimEnd());
			if (!line || !KEY_LINE.test(line)) break;
			start = from;
		}
		covered = edgeEnd;
		spans.push({ start, end: covered, kind: "privateKey" });
	});
	findKeyLines(text, spans);
}

const withoutPrefix = (line: string) => line.slice(matchAt(LINE_PREFIX, line, 0)?.[0].length ?? 0);

/** From the start of a key without an end: as far as the lines look like one. */
function keyBody(text: string, from: number, limit: number) {
	const body = text.slice(from, limit);
	const breaks = /\r?\n|\\r\\n|\\n/g;
	let end = 0;
	for (let at = 0; at < body.length; ) {
		breaks.lastIndex = at;
		const next = breaks.exec(body);
		const stop = next?.index ?? body.length;
		const line = withoutPrefix(body.slice(at, stop));
		if (!KEY_LINE.test(line)) {
			// On one line with other text, as in cut off JSON.
			const start = /^[ \t]*[A-Za-z0-9+/=]{16,}/.exec(body.slice(at, stop));
			return from + (start ? at + start[0].length : end);
		}
		end = stop;
		if (!next) break;
		at = next.index + next[0].length;
	}
	return from + end;
}

/** Lines from the middle of a key, with neither end. Certificates look the same, so those are left out. */
function findKeyLines(text: string, spans: Span[]) {
	const lines = /^[ \t]*[A-Za-z0-9+/]{64}(?:[A-Za-z0-9+/]{6}|[A-Za-z0-9+/]{12})?\r?$/gm;
	const publicBlocks = [
		...text.matchAll(/-----(BEGIN|END) (?:[A-Z0-9]{1,20} ){0,4}(?:CERTIFICATE|PUBLIC KEY)-----/g),
	];
	let block = 0;
	let first = -1;
	let last = -1;
	let count = 0;
	const close = () => {
		if (count >= 2) spans.push({ start: first, end: last, kind: "privateKey" });
		count = 0;
	};
	for (const line of text.matchAll(lines)) {
		while ((publicBlocks[block]?.index ?? Number.POSITIVE_INFINITY) < line.index) block++;
		const isPublic = publicBlocks[block - 1]?.[1] === "BEGIN" || publicBlocks[block]?.[1] === "END";
		// Checksums are 64 characters too, but in one case.
		if (isPublic || !/[g-z]/.test(line[0]) || !/[A-Z]/.test(line[0])) continue;
		if (line.index > last + 2) {
			close();
			first = line.index;
		}
		last = line.index + line[0].trimEnd().length;
		count++;
	}
	close();
}

const RUN = /[A-Za-z0-9_.+/=-]/;
const looksRandom = (piece: string) =>
	(/[0-9]/.test(piece) && /[A-Za-z]/.test(piece) && piece.length >= 6) || piece.length >= 24;
/** How many following lines are joined to find a token that was wrapped. */
const JOINED = 7;

/** Tokens broken over lines, as terminals and loggers with a fixed width do. */
function findWrapped(text: string, spans: Span[]) {
	const lines: { start: number; end: number; whole: boolean }[] = [];
	for (let at = 0; at <= text.length; ) {
		const end = lineEnd(text, at);
		const start = at + (matchAt(LINE_PREFIX, text, at)?.[0].length ?? 0);
		let run = Math.min(start, end);
		while (run < end && RUN.test(text[run] as string)) run++;
		lines.push({ start: Math.min(start, end), end: run, whole: run === end });
		const next = text.indexOf("\n", end);
		if (next < 0) break;
		at = next + 1;
	}
	let from = 0;
	let after = 0;
	for (let i = 0; i + 1 < lines.length; i++) {
		// The last word of this line, and the first of those below it.
		const eol = lineEnd(text, from);
		let tail = eol;
		while (tail > from && RUN.test(text[tail - 1] as string)) tail--;
		from = text.indexOf("\n", eol) + 1;
		const line = lines[i];
		if (!line || tail === eol || i < after) continue;
		if (line.whole) tail = line.start;
		const pieces = [{ start: tail, end: eol }];
		for (let j = i + 1; j <= i + JOINED && j < lines.length; j++) {
			const piece = lines[j];
			if (!piece || piece.end === piece.start) break;
			pieces.push(piece);
			if (!piece.whole) break;
		}
		if (pieces.length < 2) continue;
		const joined = pieces.map((piece) => text.slice(piece.start, piece.end)).join("");
		const firstLength = eol - tail;
		for (const match of joined.matchAll(joinedPattern)) {
			if (match.index >= firstLength) break;
			if (match.index + match[0].length <= firstLength) continue;
			// Whole on its own line already? Then what follows only belongs to it if it looks like more of it.
			let length = firstLength;
			let end = eol;
			let used = 0;
			for (const piece of pieces.slice(1)) {
				if (length >= match.index + match[0].length) break;
				const head = joined.slice(match.index, length);
				const complete = [...head.matchAll(joinedPattern)][0]?.index === 0;
				const words = text.slice(piece.start, piece.end);
				if (complete && !looksRandom(words)) break;
				const left = match.index + match[0].length - length;
				length += words.length;
				end = piece.start + Math.min(words.length, left);
				used++;
			}
			if (!used) continue;
			after = i + used;
			// A token longer than what was joined.
			while (used >= JOINED && lines[after + 1]?.whole) {
				const more = lines[after + 1];
				if (!more || !looksRandom(text.slice(more.start, more.end))) break;
				end = more.end;
				after++;
			}
			spans.push({ start: tail + match.index, end, kind: tokenKind(match) });
		}
	}
}

function find(text: string): Span[] {
	const spans: Span[] = [];
	findPrivateKeys(text, spans);
	for (const match of text.matchAll(tokenPattern))
		spans.push({ start: match.index, end: match.index + match[0].length, kind: tokenKind(match) });
	for (const [kind, pattern] of AFTER)
		for (const match of text.matchAll(pattern)) {
			const place = match.indices?.[1];
			if (place) spans.push({ start: place[0], end: place[1], kind });
		}
	for (const match of text.matchAll(/<([A-Za-z0-9_.:-]{1,100})>([^<\n]{1,2000})<\//dg)) {
		const [, name = "", value = ""] = match;
		const kind = nameKind(name);
		const place = match.indices?.[2];
		if (kind && place && !harmless(value, name, kind) && !matchAt(markerHere, text, place[0]))
			spans.push({ start: place[0], end: place[1], kind });
	}
	findAddresses(text, spans);
	findNamed(text, spans);
	if (text.includes("\n")) findWrapped(text, spans);
	spans.sort((a, b) => a.start - b.start || b.end - a.end);
	const merged: Span[] = [];
	for (const span of spans) {
		const last = merged.at(-1);
		if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
		else merged.push({ ...span });
	}
	return merged;
}

/** Where the secrets are in a text, from the first to the last. For checking a change, never to send. */
export const secretParts = (text: string): { start: number; end: number }[] => find(text);

export type Hidden = { text: string; hidden: number };
type Mark = (kind: Kind, secret: string) => string;
const plain: Mark = (kind) => marker(kind);

function replace(text: string, spans: Span[], from: number, to: number, mark: Mark): Hidden {
	let result = "";
	let at = from;
	let hidden = 0;
	for (const span of spans) {
		if (span.end <= from || span.start >= to) continue;
		if (span.start > at) result += text.slice(at, span.start);
		result += mark(span.kind, text.slice(span.start, span.end));
		at = Math.min(span.end, to);
		hidden++;
	}
	return { text: result + text.slice(at, to), hidden };
}

/** For all text that leaves the server: output, summaries, reasons and error messages. */
export const hideSecrets = (text: string): Hidden =>
	replace(text, find(text), 0, text.length, plain);

/**
 * A part of a text, judged by the whole. Reading a file from the middle of a key would otherwise show the
 * half that doesn't look like one. Give as much around the part as there is, at least 16 KB.
 */
export const hideInPart = (text: string, from: number, to: number): Hidden =>
	replace(text, find(text), from, to, plain);

/** For a program's arguments, each by itself, so a value with spaces is hidden whole. */
export function hideInArguments(list: readonly string[]): { list: string[]; hidden: number } {
	let hidden = 0;
	const program = (list[0] ?? "").split("/").at(-1) ?? "";
	const secretFlag = /^(?:mysql|mariadb|sshpass)/.test(program)
		? /^-p/
		: /^redis-/.test(program)
			? /^-a/
			: /^curl/.test(program)
				? /^-u/
				: null;
	const hide = (text: string) => {
		hidden++;
		return `${text}${marker("password")}`;
	};
	const result = list.map((argument, i) => {
		const previous = list[i - 1] ?? "";
		if (i && secretFlag?.test(argument) && argument.length > 2) return hide(argument.slice(0, 2));
		if (secretFlag?.test(previous) && previous.length === 2 && !argument.startsWith("-"))
			return hide("");
		if (/^--?[A-Za-z]/.test(previous) && !previous.includes("=") && !argument.startsWith("-")) {
			const kind = nameKind(previous);
			if (kind && !harmless(argument, previous, kind)) return hide("");
		}
		const setting = /^(-{0,2}[A-Za-z0-9_.-]{1,100}=)([\s\S]+)$/.exec(argument);
		if (setting) {
			const [, name = "", value = ""] = setting;
			const kind = nameKind(name.slice(0, -1));
			if (kind && !harmless(value, name, kind)) return hide(name);
		}
		const cleaned = hideSecrets(argument);
		hidden += cleaned.hidden;
		return cleaned.text;
	});
	return { list: result, hidden };
}

/** Cells to hide whole: in a column named like a secret, or the value beside a name like one. */
function secretCell(columns: string[], row: (string | null)[], index: number): Kind | null {
	const cell = row[index];
	const column = columns[index] ?? "";
	if (!cell) return null;
	const kind = nameKind(column);
	if (kind) return harmless(cell, column, kind) ? null : kind;
	if (!/^(?:value|val|setting|setting_value|config_value|option_value|meta_value)$/i.test(column))
		return null;
	for (const [i, other] of row.entries()) {
		if (i === index || !other || !/^[A-Za-z0-9_.:-]{1,100}$/.test(other)) continue;
		if (!/name|key|setting|option|variable/i.test(columns[i] ?? "")) continue;
		const named = nameKind(other);
		if (named && !harmless(cell, other, named)) return named;
	}
	return null;
}

function hideRow(columns: string[], row: (string | null)[], mark: Mark, sent?: Set<string>) {
	let hidden = 0;
	const cells = row.map((cell, i) => {
		if (cell === null || sent?.has(columns[i] ?? "") || wholeMarker.test(cell)) return cell;
		const kind = secretCell(columns, row, i);
		if (kind) {
			hidden++;
			return mark(kind, cell);
		}
		const result = replace(cell, find(cell), 0, cell.length, mark);
		hidden += result.hidden;
		return result.text;
	});
	return { cells, hidden };
}

export function hideInOutput(output: Output): Output {
	if (output.type === "nothing") return output;
	if (output.type === "text") {
		const { text, hidden } = hideSecrets(output.text);
		return { ...output, text, hidden: output.hidden + hidden };
	}
	let hidden = output.hidden;
	const rows = output.rows.map((row) => {
		const result = hideRow(output.columns, row, plain);
		hidden += result.hidden;
		return result.cells;
	});
	return { ...output, rows, hidden };
}

/** Columns whose new value comes from the agent. */
function columnsSent(operation: Operation) {
	if (operation.kind === "database.update") return new Set(Object.keys(operation.set));
	if (operation.kind === "database.insert") return new Set(operation.rows.flatMap(Object.keys));
	return new Set<string>();
}

/**
 * For what a person approves. Two rules make that safe:
 * - What the agent itself sent is never hidden in `after`. The service has it anyway, and otherwise an
 *   agent could dress up something harmful as a secret to keep it from the person.
 * - Secrets are numbered, the same number for the same secret, so a change from one to another shows.
 */
export function hideInPreview(preview: Preview, operation: Operation): Preview {
	if (preview.type !== "file" && preview.type !== "rows") return preview;
	const numbers = new Map<string, number>();
	const mark: Mark = (kind, secret) => {
		const number = numbers.get(secret) ?? numbers.size + 1;
		numbers.set(secret, number);
		return marker(kind, number);
	};
	const hide = (text: string | null) =>
		text === null ? null : replace(text, find(text), 0, text.length, mark).text;
	if (preview.type === "file") {
		const sent = operation.kind === "file.write" && preview.after === operation.content;
		return {
			...preview,
			before: hide(preview.before),
			after: sent ? preview.after : hide(preview.after),
		};
	}
	const { columns } = preview;
	const sent = columnsSent(operation);
	return {
		...preview,
		changes: preview.changes.map(({ before, after }) => ({
			before: before && hideRow(columns, before, mark).cells,
			after: after && hideRow(columns, after, mark, sent).cells,
		})),
	};
}

/** Before the plan is hashed: the hash must cover what the person is shown. */
export const hideInPlan = (plan: Plan): Plan => ({
	...plan,
	summary: hideSecrets(plan.summary).text,
	preview: hideInPreview(plan.preview, plan.operation),
});
