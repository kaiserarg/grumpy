import { COMMENT, STRING, type Tokens, WORD } from "./lex.ts";
import { reader, under } from "./read.ts";
import type { Found } from "./symbols.ts";

const MODIFIERS = new Set(
	"export default declare abstract public private protected static readonly override async get set accessor".split(
		" ",
	),
);
/** Deeper than this nobody names things, and the call stack has an end. */
const DEEPEST = 40;

/** TypeScript and JavaScript. */
export function javascript(t: Tokens, found: Found): void {
	const { text, kind, start, end, pair, breaks, inTag } = t;
	const { count, skip, back, is, word, after, jump, fresh, types } = reader(t);
	const unquote = (k: number) => text.slice(start[k]! + 1, end[k]! - 1);

	/** Whether the "{" at k is part of a type, as in ": { a: number }", and not the body of something. */
	const isType = (k: number) => {
		const b = back(k - 1);
		return (
			[":", "|", "&", "<", ",", "(", "=", "?"].some((m) => is(b, m)) ||
			(is(b, ">") && is(b - 1, "=")) ||
			/^(is|extends|keyof|readonly|infer)$/.test(word(b))
		);
	};
	/** The "{" of a body that starts at or after k, or -1 when the statement ends without one. */
	const body = (k: number, to: number) => {
		for (let m = k; m < to; m = after(m)) {
			if (is(m, ";") || is(m, "}")) return -1;
			if (is(m, "{") && !isType(m)) return m;
			if (m > k && ends(m)) return -1;
			m = jump(m);
		}
		return -1;
	};
	/** Whether a new statement starts at k, going by the line break before it when there is no ";". */
	const ends = (k: number) => {
		if (!fresh(k)) return false;
		const b = back(k - 1);
		if (b < 0) return true;
		// A "!" that ends a line belongs to what is before it: value!
		const open = kind[b] !== WORD && kind[b] !== STRING && !/[)\]}>!]/.test(text[start[b]!]!);
		const unfinished =
			(open && !(/[+-]/.test(text[start[b]!]!) && is(b - 1, text[start[b]!]!))) ||
			(is(b, ">") && is(b - 1, "=")) ||
			/^(extends|implements|keyof|typeof|in|instanceof|new|await|return|as|satisfies|is|const|let|var)$/.test(
				word(b),
			);
		if (unfinished) return false;
		if (kind[k] === WORD) return !/^(extends|implements|in|instanceof|as|satisfies|is|of)$/.test(word(k));
		if (kind[k] === STRING) return text[start[k]!] !== "`";
		if (is(k, "@") || is(k, "{") || is(k, "!") || is(k, "}")) return true;
		return /[+-]/.test(text[start[k]!]!) && text[start[k]!] === text[start[k]! + 1];
	};
	/** The last token of the statement that k is in. */
	const finish = (k: number, to: number, comma = false) => {
		for (let m = k; m < to; m++) {
			if (kind[m] === COMMENT) continue;
			if (is(m, ";")) return m;
			if (comma && is(m, ",")) return back(m - 1);
			if (m > k && ends(m)) return back(m - 1);
			m = jump(m);
		}
		return back(to - 1);
	};
	/** `open` is where the body starts: what is before it is the signature. */
	const add = (name: string, from: number, last: number, open = -1) => {
		if (last >= from && last < count)
			found(name, start[from]!, end[last]!, open > from ? end[back(open - 1)]! : undefined);
	};

	/**
	 * The value of something named: what it holds gets that name in front. An object counts when it is the value,
	 * is handed to a call, or is what one function returns: create((set) => ({ count: 0 })). Deeper than that, or
	 * with `data` off, it is something the code does and not something it defines.
	 */
	const value = (from: number, to: number, scope: string, depth: number, data = true) => {
		if (depth > DEEPEST) return;
		let arrows = 0;
		for (let k = skip(from); k < to; k = after(k)) {
			if (word(k) === "class" && !is(k - 1, ".")) {
				const open = body(after(k), to);
				if (open > 0) {
					members(open + 1, pair[open]!, scope, depth + 1);
					k = pair[open]!;
				}
			} else if (word(k) === "function" && !is(k - 1, ".")) {
				let args = after(k);
				while (args < to && !is(args, "(")) args = after(args);
				const open = args < to ? body(after(jump(args)), to) : -1;
				if (open > 0) {
					statements(open + 1, pair[open]!, scope, false, depth + 1);
					k = pair[open]!;
				}
			} else if (is(k, "(") && arrow(k, to)) {
				// What it takes apart, and the types of that, are not its own.
				k = jump(k);
			} else if (is(k, "=") && is(k + 1, ">")) {
				arrows++;
				k++;
			} else if (is(k, "{") && pair[k]! > k && !inTag.has(k)) {
				const b = back(k - 1);
				const block =
					(is(b, ">") && is(b - 1, "=")) || is(b, ")") || /^(do|try|finally|else|static)$/.test(word(b));
				if (block) statements(k + 1, pair[k]!, scope, false, depth + 1);
				else if (data && arrows < 2 && !isPattern(k)) properties(k + 1, pair[k]!, scope, depth + 1);
				k = pair[k]!;
			}
		}
	};
	/** "({ a, b }) =>" takes things apart; it doesn't define a and b. */
	const isPattern = (k: number) => {
		const close = after(pair[k]!);
		if (is(close, "=") && !is(close + 1, "=")) return true;
		const b = back(k - 1);
		if (!is(b, "(") && !is(b, ",")) return false;
		let m = close;
		while (m < count && !is(m, ")") && !is(m, ";") && !is(m, "}")) m = after(jump(m));
		return is(m, ")") && is(after(m), "=") && is(after(m) + 1, ">");
	};

	/** Between the braces of an object. */
	const properties = (from: number, to: number, scope: string, depth: number) => {
		if (depth > DEEPEST) return;
		let k = skip(from);
		while (k < to) {
			let stop = k;
			while (stop < to && !is(stop, ",")) stop = jump(stop) + 1;
			member(k, Math.min(stop, to), scope, depth, true);
			k = skip(stop + 1);
		}
	};
	/** Between the braces of a class, an interface or a type. */
	const members = (from: number, to: number, scope: string, depth: number) => {
		if (depth > DEEPEST) return;
		let k = skip(from);
		while (k < to) {
			if (is(k, ";") || is(k, ",")) {
				k = after(k);
				continue;
			}
			k = skip(Math.max(k, member(k, to, scope, depth, false)) + 1);
		}
	};
	/** One property, field or method from k. Returns its last token. */
	const member = (first: number, to: number, scope: string, depth: number, object: boolean): number => {
		let k = first;
		while (is(k, "@")) {
			k = after(k);
			while (is(after(k), ".")) k = after(after(k));
			if (is(k, "(")) k = jump(k);
			else if (is(after(k), "(")) k = jump(after(k));
			k = after(k);
		}
		for (; k < to; k = after(k)) {
			const n = after(k);
			const named = n < to && (kind[n] === WORD || kind[n] === STRING || is(n, "[") || is(n, "*"));
			if (is(k, "*") || (MODIFIERS.has(word(k)) && named && !(object && breaks[n] && kind[n] === WORD)))
				continue;
			break;
		}
		if (word(k) === "static" && is(after(k), "{")) {
			const open = after(k);
			statements(open + 1, pair[open]!, scope, false, depth + 1);
			return jump(open);
		}
		if (is(k, ".")) return to - 1;
		let name = word(k);
		if (kind[k] === STRING) name = unquote(k);
		else if (is(k, "[") && pair[k]! > k) {
			const inner = after(k);
			// [key: string]: a rule about keys, not a key.
			name = is(after(inner), ":") ? "" : `[${text.slice(end[k]!, start[pair[k]!]!).trim()}]`;
			k = pair[k]!;
		}
		const full = name ? under(scope, name) : "";
		let n = after(k);
		while (is(n, "?") || is(n, "!")) n = after(n);
		const past = types(n, to);
		let last: number;
		if (is(past, "(") && past < to) {
			const args = jump(past);
			const open = body(after(args), to);
			if (open > 0) {
				last = jump(open);
				if (full) add(full, first, last, open);
				statements(open + 1, last, full || scope, false, depth + 1);
				return last;
			}
			last = object ? back(to - 1) : finish(args, to, true);
		} else {
			last = object ? back(to - 1) : finish(k, to, !scope);
			if (full && !object) last = fieldEnd(k, last);
			if (full && n <= last) value(object ? n + 1 : assigned(n, last), last + 1, full, depth + 1);
		}
		if (full) add(full, first, last);
		return last;
	};
	/** In an interface written on one line "," separates as well as ";". */
	const fieldEnd = (k: number, last: number) => {
		for (let m = k; m <= last; m = jump(m) + 1) {
			if (is(m, "=") || is(m, "<")) return last;
			if (is(m, ",")) return back(m - 1);
		}
		return last;
	};
	/** Where the value starts: past the "=" of "name: Type = value". */
	const assigned = (k: number, last: number) => {
		for (let m = k; m <= last; m = jump(m) + 1)
			if (is(m, "=") && !(is(m + 1, ">") && start[m + 1] === end[m])) return m + 1;
		return last + 1;
	};

	const variables = (first: number, k: number, to: number, scope: string, top: boolean, depth: number) => {
		const stop = finish(k, to);
		const parts: { from: number; to: number }[] = [];
		let from = after(k);
		for (let m = from; m <= stop; m = jump(m) + 1) {
			const past = types(m, stop);
			if (past > m && ["(", "=", ",", "{"].some((mark) => is(past, mark))) m = past;
			if (is(m, ",")) {
				parts.push({ from, to: back(m - 1) });
				from = after(m);
			}
		}
		parts.push({ from, to: is(stop, ";") ? back(stop - 1) : stop });
		for (const part of parts) {
			const whole = parts.length === 1 ? { from: first, to: stop } : part;
			const at = part.from;
			if (is(at, "{") || is(at, "[")) {
				for (let m = after(at); m < pair[at]!; m = after(m))
					if (top && kind[m] === WORD && !is(after(m), ":") && !is(back(m - 1), "="))
						add(under(scope, word(m)), whole.from, whole.to);
				continue;
			}
			const name = under(scope, word(at));
			const begins = assigned(after(at), part.to);
			const v = skip(begins);
			const callable = /^(async|function|class)$/.test(word(v)) || arrow(v, part.to);
			if (top || callable) {
				add(name, whole.from, whole.to, callable ? opens(v, part.to) : -1);
				value(begins, part.to + 1, name, depth + 1);
			} else value(begins, part.to + 1, scope, depth + 1, false);
		}
		return stop;
	};
	/** Where the signature of a function that is a value ends: before its body, or at the "=>". */
	const opens = (value: number, last: number) => {
		const k = word(value) === "async" ? after(value) : value;
		if (word(k) === "class") return -1;
		if (word(k) !== "function") return arrowAt(k, last);
		let args = after(k);
		while (args < last && !is(args, "(")) args = after(args);
		return body(after(jump(args)), last);
	};
	const arrow = (k: number, last: number) => arrowAt(k, last) > 0;
	const arrowAt = (k: number, last: number) => {
		const args = types(k, last);
		let m = after(is(args, "(") ? jump(args) : args);
		if (is(args, "(") && is(m, ":")) while (m < last && !(is(m, "=") && is(m + 1, ">"))) m = jump(m) + 1;
		return is(m, "=") && is(m + 1, ">") ? m : -1;
	};

	/** Statements between two tokens. At the top of a file every variable counts, inside a function only functions. */
	const statements = (from: number, to: number, scope: string, top: boolean, depth: number) => {
		if (depth > DEEPEST) return;
		let k = skip(from);
		while (k < to) k = skip(Math.max(k, statement(k, to, scope, top, depth)) + 1);
	};
	const statement = (first: number, to: number, scope: string, top: boolean, depth: number): number => {
		let k = first;
		while (is(k, "@")) {
			k = after(k);
			while (is(after(k), ".")) k = after(after(k));
			if (is(k, "(")) k = jump(k);
			else if (is(after(k), "(")) k = jump(after(k));
			k = after(k);
		}
		let standard = false;
		while (
			/^(export|default|declare|abstract|async)$/.test(word(k)) &&
			!is(after(k), ":") &&
			!is(after(k), ".") &&
			!is(after(k), "=")
		) {
			if (word(k) === "default") standard = true;
			const n = after(k);
			if (word(k) === "async" && word(n) !== "function") break;
			k = n;
		}
		const w = word(k);
		const n = after(k);
		if (w === "function") {
			const named = is(n, "*") ? after(n) : n;
			const name = word(named) || (standard ? "default" : "");
			let args = named;
			while (args < to && !is(args, "(")) args = after(args);
			const open = body(after(jump(args)), to);
			const last = open > 0 ? jump(open) : finish(args, to);
			const full = name ? under(scope, name) : scope;
			// An overload has no body: all of it is signature.
			if (name) add(full, first, last, open > 0 ? open : last + 1);
			if (open > 0) statements(open + 1, last, full, false, depth + 1);
			return last;
		}
		if (w === "const" && word(n) === "enum") k = n;
		const next = after(k);
		if (
			/^(class|interface|enum|namespace|module)$/.test(word(k)) &&
			(kind[next] === WORD || kind[next] === STRING || (standard && w === "class"))
		) {
			const kinds = word(k);
			const open = body(next, to);
			if (open > 0) {
				const unnamed = is(next, "{") || word(next) === "extends";
				let name = unnamed ? "default" : kind[next] === STRING ? unquote(next) : word(next);
				for (let m = after(next); is(m, ".") && m < open; m = after(after(m))) name += `.${word(after(m))}`;
				const full = under(scope, name);
				const last = jump(open);
				add(full, first, last, kinds === "class" ? open : -1);
				if (kinds === "enum") properties(open + 1, last, full, depth + 1);
				else if (kinds === "namespace" || kinds === "module")
					statements(open + 1, last, full, true, depth + 1);
				else members(open + 1, last, full, depth + 1);
				return last;
			}
		}
		if (w === "global" && is(n, "{")) {
			statements(n + 1, pair[n]!, scope, true, depth + 1);
			return jump(n);
		}
		if (w === "type" && kind[n] === WORD && (is(types(after(n), to), "=") || is(after(n), "="))) {
			const last = finish(types(after(n), to), to);
			const full = under(scope, word(n));
			if (top) add(full, first, last);
			let m = after(types(after(n), to));
			while (is(m, "|") || is(m, "&")) m = after(m);
			if (top && is(m, "{") && (m === last || jump(m) >= back(last - 1)))
				members(m + 1, pair[m]!, full, depth + 1);
			return last;
		}
		if (/^(const|let|var|using)$/.test(w) && (kind[n] === WORD || is(n, "{") || is(n, "[")))
			return variables(first, k, to, scope, top, depth);
		if (
			/^(import|return|throw|break|continue)$/.test(w) ||
			(w === "" && is(k, "{") === false && !is(k, "("))
		) {
			const last = finish(k, to);
			if (w === "return" || w === "")
				value(k + (w ? 1 : 0), last + 1, scope, depth + 1, w === "return" && scope !== "");
			return last;
		}
		if (standard) {
			const last = finish(k, to);
			add(under(scope, "default"), first, last);
			value(k, last + 1, under(scope, "default"), depth + 1);
			return last;
		}
		if (is(k, "{")) {
			statements(k + 1, pair[k]!, scope, top, depth + 1);
			return jump(k);
		}
		if (/^(if|for|while|switch|with|catch|else|do|try|finally)$/.test(w)) {
			const m = w === "for" && word(n) === "await" ? after(n) : n;
			return is(m, "(") ? jump(m) : k;
		}
		// exports.a = …, module.exports = …, Thing.prototype.b = …
		const last = finish(k, to);
		if (kind[k] === WORD) {
			const path = [w];
			let m = n;
			while (is(m, ".") && kind[after(m)] === WORD) {
				path.push(word(after(m)));
				m = after(after(m));
			}
			if (is(m, "=") && !is(m + 1, "=") && !is(m + 1, ">")) {
				const name = path.filter(
					(p, i) =>
						p !== "prototype" &&
						!(i === 0 && /^(module|exports|this|window|globalThis)$/.test(p)) &&
						!(i === 1 && p === "exports" && w === "module"),
				);
				const v = after(m);
				const callable = /^(async|function|class)$/.test(word(v)) || arrow(v, last);
				if (path.length > 1 && (top || callable) && w !== "this") {
					const full = under(scope, name.join(".") || "default");
					add(full, first, last);
					value(m + 1, last + 1, name.length ? full : scope, depth + 1);
					return last;
				}
			}
		}
		value(k, last + 1, scope, depth + 1, false);
		return last;
	};
	statements(0, count, "", true, 0);
}
