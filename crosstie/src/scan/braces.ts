import { LINE, STRING, type Tokens, WORD } from "./lex.ts";
import { reader, under } from "./read.ts";
import type { Found } from "./symbols.ts";

/** Go, Rust, Kotlin, PHP, Java, C# and C/C++: languages where a body stands in braces. */
export function braces(t: Tokens, found: Found): void {
	if (t.lang === "go") go(t, found);
	else if (t.lang === "rust" || t.lang === "kotlin" || t.lang === "php") keywords(t, found);
	else typed(t, found);
}

function go(t: Tokens, found: Found): void {
	const { kind, start, end } = t;
	const { count, skip, is, word, after, before, jump, fresh } = reader(t);
	const add = (name: string, from: number, last: number) => found(name, start[from]!, end[last]!);
	/** The last token of a statement: the line ends after something that can end one. */
	const finish = (k: number, to: number) => {
		let last = k;
		for (let m = k; m < to; m = after(m)) {
			if (is(m, ";")) return last;
			if (
				m > k &&
				fresh(m) &&
				(kind[last] === WORD || kind[last] === STRING || /[)\]}]/.test(t.text[start[last]!]!))
			)
				return last;
			last = m = jump(m);
		}
		return last;
	};
	/** Each statement in a group, or the one that follows the keyword. */
	const each = (k: number, from: number, take: (first: number, last: number, begin: number) => void) => {
		if (!is(k, "(")) {
			const last = finish(k, count);
			take(k, last, from);
			return last;
		}
		const close = jump(k);
		for (let m = after(k); m < close; ) {
			const last = finish(m, close);
			take(m, last, m);
			m = after(last);
			while (is(m, ";")) m = after(m);
		}
		return close;
	};
	const names = (k: number, last: number) => {
		const all = [word(k)];
		for (let m = after(k); is(m, ",") && m < last; m = after(after(m))) all.push(word(after(m)));
		return all.filter((n) => n && n !== "_");
	};
	for (let k = skip(0); k < count; k = after(k)) {
		const w = word(k);
		if (w === "func") {
			let n = after(k);
			let owner = "";
			if (is(n, "(")) {
				for (let m = after(n); m < jump(n); m = after(m)) {
					if (is(m, "[")) break;
					owner = word(m) || owner;
				}
				n = after(jump(n));
			}
			const name = word(n);
			let m = after(n);
			if (is(m, "[")) m = after(jump(m));
			let last = jump(m);
			for (m = after(last); m < count && !fresh(m); m = after(m)) {
				const body = is(m, "{") && !/^(interface|struct)$/.test(word(before(m)));
				last = m = jump(m);
				if (body) break;
			}
			if (name) add(under(owner, name), k, last);
			k = last;
		} else if (w === "type") {
			k = each(after(k), k, (first, last, begin) => {
				const name = word(first);
				if (!name) return;
				add(name, begin, last);
				let m = after(first);
				if (is(m, "[") && word(after(m)) && !is(after(after(m)), "]")) m = after(jump(m));
				if (is(m, "=")) m = after(m);
				if (!/^(struct|interface)$/.test(word(m)) || !is(after(m), "{")) return;
				each2(after(m), (from, to) => {
					if (is(after(from), "(") || is(after(from), ","))
						for (const n of names(from, to)) add(under(name, n), from, to);
					else if (
						after(from) > to ||
						kind[after(from)] === STRING ||
						is(after(from), ".") ||
						is(from, "*")
					) {
						let own = "";
						for (let p = from; p <= to && kind[p] !== STRING && !is(p, "["); p = after(p))
							own = word(p) || own;
						if (own) add(under(name, own), from, to);
					} else if (word(from)) add(under(name, word(from)), from, to);
				});
			});
		} else if (w === "const" || w === "var") {
			let counted = -1;
			k = each(after(k), k, (first, last, begin) => {
				let valued = false;
				for (let m = first; m <= last; m = after(jump(m))) if (is(m, "=")) valued = true;
				// "B" under "A = iota" has its value from its place, so what stands between belongs to it.
				if (valued || w === "var") counted = begin;
				for (const n of names(first, last)) add(n, counted < 0 ? begin : counted, last);
			});
		} else k = jump(k);
	}
	function each2(open: number, take: (first: number, last: number) => void) {
		const close = jump(open);
		for (let m = after(open); m < close; ) {
			const last = finish(m, close);
			take(m, last);
			m = after(last);
			while (is(m, ";")) m = after(m);
		}
	}
}

const FUNCTION: Record<string, string> = { rust: "fn", kotlin: "fun", php: "function" };
const HOLDERS = {
	rust: /^(struct|enum|union|trait|mod|impl)$/,
	kotlin: /^(class|interface|object)$/,
	php: /^(class|interface|trait|enum)$/,
} as Record<string, RegExp>;
const VALUES = {
	rust: /^(const|static|type|macro_rules)$/,
	kotlin: /^(val|var|typealias)$/,
	php: /^(const|case)$/,
} as Record<string, RegExp>;

function keywords(t: Tokens, found: Found): void {
	const { lang, kind, start, end, text } = t;
	const { count, skip, is, word, after, before, jump, fresh, types } = reader(t);
	const add = (name: string, from: number, last: number) => found(name, start[from]!, end[last]!);
	const kotlin = lang === "kotlin";
	/** In Kotlin a line break ends a statement, unless one side can't stand alone. */
	const ends = (k: number) => {
		if (!kotlin || !fresh(k)) return false;
		const b = before(k);
		if (b >= 0 && kind[b] !== WORD && kind[b] !== STRING && !/[)\]}>!]/.test(text[start[b]!]!)) return false;
		if (/^(else|as|in|is|by|where)$/.test(word(k))) return false;
		return kind[k] === WORD || kind[k] === STRING || /[@}{([+-]/.test(text[start[k]!]!);
	};
	const finish = (k: number, to: number) => {
		let last = k;
		for (let m = k; m < to; m = after(m)) {
			if (is(m, ";")) return kotlin ? last : m;
			if (m > k && ends(m)) return last;
			last = m = jump(m);
		}
		return last;
	};
	const clean = (name: string) => name.replace(/^r#/, "").replaceAll("`", "");
	const attribute = (k: number) => {
		if (lang !== "kotlin" && is(k, "#")) {
			const open = is(after(k), "!") ? after(after(k)) : after(k);
			return is(open, "[") ? after(jump(open)) : k;
		}
		if (!kotlin || !is(k, "@")) return k;
		let m = after(k);
		while (is(after(m), ":") || is(after(m), ".")) m = after(after(m));
		m = after(m);
		const past = types(m, count);
		return is(past, "(") && !fresh(past) ? after(jump(past)) : past;
	};
	/** Names in a list like "A(1), B { … }, pub c: T". */
	const list = (from: number, to: number, scope: string, only?: RegExp) => {
		for (let k = skip(from); k < to; ) {
			const first = k;
			for (let past = attribute(k); past !== k; past = attribute(k)) k = past;
			let named = "";
			let stop = k;
			let kept = !only;
			for (; stop < to && !is(stop, ",") && !is(stop, ";"); stop = after(jump(stop))) {
				if (named && !only) continue;
				if (only?.test(word(stop))) kept = true;
				else if (word(stop) && kept && !named && word(stop) !== "pub") named = word(stop);
				const past = types(stop, to);
				if (past > stop) stop = before(past);
			}
			if (named) add(under(scope, clean(named)), first, before(stop));
			if (is(stop, ";")) return stop;
			k = after(stop);
		}
		return to;
	};

	const block = (from: number, to: number, scope: string, inside: boolean, depth: number) => {
		if (depth > 40) return;
		let first = -1;
		/** The last token of an annotation or a modifier: a new line after it is still the same definition. */
		let lead = -1;
		for (let k = skip(from); k < to; k = after(k)) {
			const past = attribute(k);
			if (past > k) {
				if (first < 0 || (before(k) !== lead && fresh(k))) first = k;
				k = lead = before(past);
				continue;
			}
			const w = word(k);
			// "Foo::class" and "it.fun" are uses.
			const used = is(before(k), ".") || is(before(k), ":") || is(before(k), ">");
			const at = first < 0 ? k : first;
			const n = after(k);
			if (w === FUNCTION[lang] && !used) {
				let m = types(is(n, "&") ? after(n) : n, to);
				const path: string[] = [];
				while (m < to && !is(m, "(")) {
					if (word(m)) path.push(clean(word(m)));
					const next = types(after(m), to);
					if (next === m) break;
					m = next;
					while (is(m, ".") || is(m, "?")) m = after(m);
				}
				const name = lang === "rust" ? path[0] : path.join(".");
				let last = jump(m);
				let open = -1;
				for (m = after(last); m < to; m = after(m)) {
					if (is(m, ";")) {
						last = m;
						break;
					}
					if (kotlin && is(m, "=")) {
						last = finish(after(m), to);
						break;
					}
					if (is(m, "{")) {
						open = m;
						last = jump(m);
						break;
					}
					if (is(m, "}") || ends(m)) break;
					last = m = jump(m);
				}
				const full = name ? under(scope, name) : scope;
				if (name) add(full, at, last);
				if (open > 0) block(open + 1, last, full, true, depth + 1);
				k = last;
				first = -1;
			} else if (HOLDERS[lang]!.test(w) && !used && (word(n) || is(n, "{") || is(n, "<") || is(n, ":"))) {
				let name = clean(word(n));
				let m = after(n);
				if (w === "impl") {
					// "impl<T> Show for Thing<T>": methods belong to Thing.
					name = "";
					for (m = types(n, to); m < to && !is(m, "{") && !is(m, ";") && word(m) !== "where"; ) {
						if (word(m) === "for") name = "";
						else if (word(m) && !is(before(m), "'") && word(m) !== "dyn" && word(m) !== "mut") name = word(m);
						const next = types(after(m), to);
						m = next;
					}
				} else if (is(n, "{") || is(n, ":")) {
					// "companion object { … }": its members are used as the class's own.
					name = "";
					m = n;
				}
				if (name === "extends" || name === "implements") name = "";
				const enumeration = w === "enum" || (kotlin && word(before(k)) === "enum");
				const full = name ? under(scope, name) : scope;
				let last = before(m);
				let open = -1;
				for (; m < to; m = after(m)) {
					const next = types(m, to);
					if (next > m) m = next;
					if (is(m, ";")) {
						last = m;
						break;
					}
					if (is(m, "{")) {
						open = m;
						last = jump(m);
						break;
					}
					if (is(m, "}") || ends(m)) break;
					if (is(m, "(") && kotlin && before(m) === n) list(m + 1, jump(m), full, /^(val|var)$/);
					last = m = jump(m);
				}
				if (name && w !== "impl") add(full, at, last);
				if (open > 0) {
					let inner = open + 1;
					if (lang === "rust" && (enumeration || w === "struct" || w === "union")) list(inner, last, full);
					else {
						if (kotlin && enumeration) inner = list(inner, last, full) + 1;
						block(inner, last, full, false, depth + 1);
					}
				}
				k = last;
				first = -1;
			} else if (
				VALUES[lang]!.test(w) &&
				!used &&
				!(w === "const" && /^(fn|unsafe|async|extern|val)$/.test(word(n)))
			) {
				let m = is(n, "!") || word(n) === "mut" ? after(n) : types(n, to);
				let last = w === "macro_rules" ? jump(after(m)) : finish(m, to);
				let name = word(m);
				// PHP: "const int A = 1"
				if (lang === "php")
					for (; m <= last && !is(m, "=") && !is(m, ";"); m = after(m)) name = word(m) || name;
				else
					while (kotlin && is(after(m), ".")) {
						m = after(after(m));
						name += `.${word(m)}`;
					}
				if (kotlin && w !== "typealias")
					for (let g = after(last); g < to; g = after(last)) {
						const own = /^(private|protected|internal|inline)$/.test(word(g)) ? after(g) : g;
						if (!/^(get|set)$/.test(word(own)) || !(is(after(own), "(") || own !== g)) break;
						last = finish(own, to);
					}
				if (name && name !== "_" && !inside && !(lang === "php" && w === "case" && !scope))
					add(under(scope, clean(name)), at, last);
				k = last;
				first = -1;
			} else if (
				lang === "php" &&
				w.startsWith("$") &&
				!inside &&
				(scope || first < 0) &&
				(is(n, "=") || is(n, ";") || (scope && is(n, "{")))
			) {
				const last = is(n, "{") ? jump(n) : finish(k, to);
				add(under(scope, w), at, last);
				k = last;
				first = -1;
			} else if (is(k, "{")) {
				// if (…) { function a() {} }, and namespaces.
				if (lang === "php" || inside || word(before(before(k))) === "extern")
					block(k + 1, jump(k), scope, inside, depth + 1);
				k = jump(k);
				first = -1;
			} else if (is(k, ";") || is(k, "}") || is(k, "=") || kind[k] === undefined) first = -1;
			else if (
				w ||
				(is(k, "(") && word(before(k)) === "pub") ||
				(kind[k] === STRING && word(before(k)) === "extern")
			) {
				if (first < 0 || (ends(k) && before(k) !== lead)) first = k;
				k = jump(k);
				if (MODIFIER.test(w)) lead = k;
			} else {
				if (inside && is(k, "(")) continue;
				k = jump(k);
				if (lang !== "php" || (!is(k, "?") && !is(k, "|") && !is(k, "\\"))) first = -1;
			}
		}
	};
	block(0, count, "", false, 0);
}
const MODIFIER =
	/^(public|private|protected|internal|open|abstract|final|sealed|data|inline|value|enum|annotation|companion|override|operator|infix|suspend|tailrec|external|const|lateinit|inner|expect|actual|fun|vararg|crossinline|noinline)$/;

/** Java, C# and C/C++: the type comes first, so a definition is known by its shape. */
function typed(t: Tokens, found: Found): void {
	const { lang, kind, start, end, text } = t;
	const { count, skip, is, word, after, before, jump, two, fresh, types } = reader(t);
	const add = (name: string, from: number, last: number) =>
		found(name, start[from]!, end[Math.min(last, count - 1)]!);
	const c = lang === "c";
	const sharp = lang === "csharp";

	if (c)
		for (let k = 0; k < count; k++) {
			const name =
				kind[k] === LINE && /^#\s*define\s+(\w+)/.exec(text.slice(start[k]!, start[k]! + 300))?.[1];
			if (name) add(name, k, k);
		}

	/** "Outer::Inner<T>::name" read backwards from its last word. */
	const qualified = (k: number): string => {
		const path = [word(k)];
		if (is(before(k), "~")) {
			path[0] = `~${path[0]}`;
			k = before(k);
		}
		while (c && is(k - 1, ":") && is(k - 2, ":")) {
			let m = k - 3;
			if (is(m, ">"))
				for (let depth = 0; m >= 0; m--) {
					if (is(m, ">")) depth++;
					else if (is(m, "<") && --depth === 0) {
						m--;
						break;
					}
				}
			if (!word(m)) break;
			path.unshift(word(m));
			k = m;
		}
		return path.join(".");
	};
	const lead = (k: number, to: number): number => {
		for (;;) {
			const from = k;
			if (lang === "java" && is(k, "@") && word(after(k)) !== "interface") {
				k = after(k);
				while (is(after(k), ".")) k = after(after(k));
				k = after(k);
				if (is(k, "(")) k = after(jump(k));
			} else if (is(k, "[")) k = after(jump(k));
			else if (c && word(k) === "template") k = types(after(k), to);
			if (k === from || k >= to) return k;
		}
	};
	const entries = (from: number, to: number, scope: string) => {
		for (let k = skip(from); k < to; ) {
			const first = k;
			k = lead(k, to);
			if (is(k, ";")) return k;
			let stop = k;
			while (stop < to && !is(stop, ",") && !is(stop, ";")) stop = after(jump(stop));
			if (word(k)) add(under(scope, word(k)), first, before(stop));
			if (is(stop, ";")) return stop;
			k = after(stop);
		}
		return to;
	};
	const block = (from: number, to: number, scope: string, depth: number) => {
		if (depth > 40) return;
		for (let k = skip(from); k < to; k = after(k)) k = Math.max(k, item(k, to, scope, depth));
	};
	/** One declaration from `first`. Returns its last token. */
	const item = (first: number, to: number, scope: string, depth: number): number => {
		if (is(first, ";") || is(first, "}")) return first;
		const k = lead(first, to);
		if (k >= to) return to;
		if (c && word(k) && is(after(k), ":") && !is(after(k) + 1, ":")) return after(k);
		if (c && /^(public|private|protected)$/.test(word(k)) && is(after(after(k)), ":")) return after(after(k));
		if (
			/^(if|for|while|switch|return|do|else|goto|case|import|package|friend)$/.test(word(k)) ||
			(word(k) === "using" && (sharp || word(after(k)) === "namespace"))
		) {
			let m = k;
			while (m < to && !is(m, ";") && !is(m, "{")) m = after(jump(m));
			return Math.min(jump(m), to);
		}
		if (c && word(k) === "extern" && kind[after(k)] === STRING) {
			const open = after(after(k));
			if (!is(open, "{")) return after(k);
			block(open + 1, jump(open), scope, depth + 1);
			return jump(open);
		}
		let holder = "";
		let holds = -1;
		let paren = -1;
		let name = "";
		let equals = false;
		let list = false;
		const variables: string[] = [];
		const variable = (m: number) => {
			const b = is(m, "]") ? -1 : m;
			if (!equals && b > k && word(b)) variables.push(c ? qualified(b) : word(b));
		};
		const typedefed = c && word(k) === "typedef";
		for (let m = k; m < to; m = after(m)) {
			const w = word(m);
			if (w === "operator" && paren < 0 && (c || sharp)) {
				let p = after(m);
				let sign = "";
				if (is(p, "(") && is(after(p), ")")) {
					sign = "()";
					p = after(after(p));
				}
				for (; p < to && !is(p, "("); p = after(p))
					sign += (word(p) && sign && !/\W$/.test(sign) ? " " : "") + text.slice(start[p]!, end[p]!);
				const owner = qualified(m);
				name = `${owner}${/^\w/.test(sign) ? " " : ""}${sign}`;
				paren = p;
				m = jump(p);
				continue;
			}
			if (
				!holder &&
				paren < 0 &&
				!equals &&
				/^(class|struct|interface|enum|union|namespace|record)$/.test(w)
			) {
				const n = after(m);
				if (w !== "record" || (word(n) && /^[(<{:;]/.test(text[start[after(n)]!] ?? ""))) {
					holder = w;
					holds = n;
					if (w === "enum" || w === "record") if (/^(class|struct)$/.test(word(n))) holds = after(n);
					while (is(holds, "[") || /^(alignas|__attribute__|__declspec)$/.test(word(holds)))
						holds = is(holds, "[") ? after(jump(holds)) : after(jump(after(holds)));
					// "class EXPORT Name {"
					while (c && word(holds) && word(after(holds)) && word(after(holds)) !== "final")
						holds = after(holds);
					m = Math.max(m, holds - 1);
					if (is(holds, "{") || is(holds, ":")) m = before(holds);
				}
				continue;
			}
			if (is(m, "<") && !equals) {
				const past = types(m, to);
				if (past > m) {
					m = before(past);
					continue;
				}
			}
			if (is(m, "(")) {
				if (/^(alignas|__attribute__|__declspec|decltype|requires|explicit)$/.test(word(before(m)))) {
					m = jump(m);
					continue;
				}
				if (paren < 0 && !equals) {
					if (c && is(after(m), "*") && !holder) {
						let p = after(m);
						while (p < jump(m) && !word(p)) p = after(p);
						variables.push(word(p));
						m = after(jump(m));
						equals = true;
					} else if (holder === "record" || !holder || c) {
						let b = before(m);
						if (is(b, ">"))
							for (let d = 0; b > k; b--) {
								if (is(b, ">")) d++;
								else if (is(b, "<") && --d === 0) {
									b = before(b);
									break;
								}
							}
						name = qualified(b);
						paren = m;
						const next = after(jump(m));
						// A macro alone on its line isn't the start of what follows.
						if (c && b === k && fresh(next) && (word(next) || is(next, "}") || kind[next] === undefined))
							return jump(m);
					}
				}
				m = jump(m);
				continue;
			}
			if (is(m, "[")) {
				if (paren < 0) {
					if (sharp && word(before(m)) === "this") name = "this";
					else if (is(before(m), "]") === false && c) variable(before(m));
				}
				m = jump(m);
				continue;
			}
			if (c && is(m, ":") && /^(public|private|protected|slots|signals)$/.test(word(before(m)))) return m;
			if (is(m, ":") && paren > 0 && c && !two(m, "::") && !two(m - 1, "::")) list = true;
			if (sharp && two(m, "=>") && !equals) {
				if (paren < 0) name ||= word(before(m));
				while (m < to && !is(m, ";")) m = after(jump(m));
				if (name) add(under(scope, name), first, m);
				return m;
			}
			if (is(m, "=") && !equals) {
				if (paren < 0) variable(before(m));
				equals = true;
				if (paren > 0 && c) equals = true;
			} else if (is(m, ",") && paren < 0 && !holder) {
				variable(before(m));
				equals = false;
			} else if (is(m, ":") && c && paren < 0 && !holder && !equals && !two(m, "::") && !is(m - 1, ":")) {
				variable(before(m));
				equals = true;
			} else if (is(m, ";")) {
				if (holder === "namespace") return m;
				if (paren > 0) {
					if (name) add(under(scope, name), first, m);
					if (holder === "record") parameters(paren, under(scope, name));
				} else if (typedefed) add(under(scope, variables[0] || word(before(m))), first, m);
				else {
					if (!equals && !is(before(m), "]")) variable(before(m));
					if (!holder || variables.length)
						for (const v of variables) if (v !== word(k)) add(under(scope, v), first, m);
				}
				return m;
			} else if (is(m, "}")) return m;
			else if (is(m, "{")) {
				const close = jump(m);
				if (equals) {
					m = close;
					continue;
				}
				if (
					list &&
					(word(before(m)) || is(before(m), ">")) &&
					(is(after(close), ",") || is(after(close), "{"))
				) {
					m = close;
					continue;
				}
				if (holder && (paren < 0 || holder === "record")) {
					if (holder === "namespace") {
						block(m + 1, close, scope, depth + 1);
						return close;
					}
					let own = word(holds) ? (holder === "record" ? name || word(holds) : word(holds)) : "";
					let last = close;
					if (c) {
						// "struct A { … } a;" and "typedef struct { … } A;"
						let n = after(close);
						while (n < to && !is(n, ";") && (word(n) || is(n, "*") || is(n, ",") || is(n, "["))) {
							if (word(n) && (!own || typedefed)) {
								if (own && own !== word(n)) add(under(scope, word(n)), first, close);
								own ||= word(n);
							}
							n = after(jump(n));
						}
						if (is(n, ";")) last = n;
					}
					const full = own ? under(scope, own) : scope;
					if (own) add(full, first, last);
					if (paren > 0) parameters(paren, full);
					let inner = m + 1;
					if (holder === "enum") inner = entries(inner, close, full) + 1;
					if (inner < close) block(inner, close, full, depth + 1);
					return last;
				}
				if (paren > 0) {
					if (name) add(under(scope, name), first, close);
					return close;
				}
				const own = name || (m > k ? (c ? qualified(before(m)) : word(before(m))) : "");
				let last = close;
				if (c || (sharp && is(after(close), "=")))
					while (last < to && !is(last, ";")) last = after(jump(last));
				if (own && before(m) > k && lang !== "java") add(under(scope, own), first, Math.min(last, to - 1));
				return last;
			}
		}
		return to;
	};
	/** record Point(int x, int y): both are members. */
	const parameters = (open: number, scope: string) => {
		for (let m = after(open), first = m; m <= jump(open); m = after(m)) {
			const past = types(m, jump(open));
			if (past > m) m = past;
			if (is(m, ",") || m === jump(open)) {
				if (word(before(m))) add(under(scope, word(before(m))), first, before(m));
				first = after(m);
			} else if (is(m, "(")) m = jump(m);
		}
	};
	block(0, count, "", 0);
}
