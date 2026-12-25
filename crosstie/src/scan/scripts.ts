import { MARK, STRING, type Tokens, WORD } from "./lex.ts";
import { reader, under } from "./read.ts";
import type { Found } from "./symbols.ts";

export function python(t: Tokens, found: Found): void {
	const { text, kind, start, end } = t;
	const { count, skip, is, word, after, before, jump, fresh } = reader(t);
	/** `head` is the last token before the ":". */
	type Open = { indent: number; name: string; from: number; does: boolean; head: number };
	const open: Open[] = [];
	let last = -1;
	let decorated = -1;
	const close = (indent: number) => {
		while (open.length && open.at(-1)!.indent >= indent) {
			const o = open.pop()!;
			if (o.name) found(o.name, start[o.from]!, end[last]!, end[o.head]!);
		}
	};
	const width = (k: number) => {
		let n = 0;
		for (let at = start[k]! - 1; at >= 0 && (text[at] === " " || text[at] === "\t"); at--)
			n += text[at] === "\t" ? 8 : 1;
		return n;
	};
	/** {"port": 1}: its keys, under the name it is given to. */
	const keys = (brace: number, scope: string, depth: number) => {
		if (depth > 20) return;
		for (let k = after(brace); k < jump(brace); ) {
			let stop = k;
			while (stop < jump(brace) && !is(stop, ",")) stop = after(jump(stop));
			if (kind[k] === STRING && is(after(k), ":")) {
				const name = under(scope, text.slice(start[k]! + 1, end[k]! - 1));
				found(name, start[k]!, end[before(stop)]!);
				if (is(after(after(k)), "{")) keys(after(after(k)), name, depth + 1);
			}
			k = after(stop);
		}
	};
	for (let k = skip(0); k < count; ) {
		// k starts a line of code; the next one starts after a break outside brackets.
		let next = k;
		do {
			if (is(next, ";")) break;
			next = after(jump(next));
		} while (next < count && !fresh(next) && !is(next, ";"));
		// A ";" keeps the next statement at the same depth.
		const indent = is(before(k), ";") && !fresh(k) ? (open.at(-1)?.indent ?? -1) + 1 : width(k);
		if (!is(k, ";")) {
			close(indent);
			const from = decorated >= 0 ? decorated : k;
			const w = word(k);
			const scope = open.findLast((o) => o.name)?.name ?? "";
			const def = w === "async" ? after(k) : k;
			if (is(k, "@")) {
				if (decorated < 0) decorated = k;
			} else {
				decorated = -1;
				if (/^(def|class)$/.test(word(def)) && word(after(def))) {
					let colon = after(def);
					while (colon < next && !is(colon, ":")) colon = after(jump(colon));
					const name = under(scope, word(after(def)));
					open.push({ indent, name, from, does: word(def) === "def", head: before(colon) });
				} else if (w && !open.some((o) => o.does)) {
					let m = after(k);
					const names = [w];
					for (; is(m, ",") && word(after(m)); m = after(after(m))) names.push(word(after(m)));
					const annotated = is(m, ":") && !/^(else|try|finally|lambda)$/.test(w);
					if (w === "type" && word(m)) names[0] = word(m);
					if ((is(m, "=") && !is(m + 1, "=")) || annotated || (w === "type" && word(m))) {
						for (const n of names) found(under(scope, n), start[k]!, end[before(next)]!);
						let v = m;
						while (v < next && !is(v, "=")) v = after(jump(v));
						if (is(after(v), "{")) keys(after(v), under(scope, w), 0);
					}
				}
			}
			last = before(next);
		}
		k = is(next, ";") ? after(next) : next;
	}
	close(-1);
}

export function ruby(t: Tokens, found: Found): void {
	const { text, kind, start, end } = t;
	const { count, skip, is, word, after, before, jump, two, fresh } = reader(t);
	type Open = { name: string; from: number; does: boolean };
	const open: Open[] = [];
	const scope = () => open.findLast((o) => o.name)?.name ?? "";
	const line = (k: number) => {
		let m = k;
		for (;;) {
			m = jump(m);
			const n = after(m);
			if (n >= count || is(n, ";")) return m;
			if (fresh(n) && (kind[m] !== MARK || /[)\]}]/.test(text[start[m]!]!)) && !(is(n, ".") && word(n + 1)))
				return m;
			m = n;
		}
	};
	let loop = false;
	/** NAME = Struct.new(:a) do … end: goes on for as long as a block it opened. */
	let constant: { name: string; from: number; last: number; depth: number } | undefined;
	const settle = () => {
		if (constant) found(constant.name, start[constant.from]!, end[constant.last]!);
		constant = undefined;
	};
	for (let k = skip(0); k < count; k = after(k)) {
		if (constant && k > constant.last) {
			if (open.length > constant.depth) constant.last = line(k);
			else settle();
		}
		const w = word(k);
		if (fresh(k) || is(k, ";")) loop = false;
		if (!w) continue;
		const b = before(k);
		const n = after(k);
		// foo.class, :end and "if: value" are not keywords.
		if (
			is(b, ".") ||
			(is(b, ":") && end[b] === start[k] && !is(b - 1, ":")) ||
			(is(n, ":") && start[n] === end[k] && !is(n + 1, ":"))
		)
			continue;
		const begins =
			fresh(k) ||
			is(b, ";") ||
			(kind[b] === MARK && !/[)\]}]/.test(text[start[b]!]!)) ||
			/^(then|do|else|and|or|not)$/.test(word(b));
		if (w === "class" || w === "module") {
			if (!begins) continue;
			let name = "";
			let m = n;
			if (!is(n, "<")) {
				name = word(m);
				while (is(m + 1, ":") && is(m + 2, ":")) {
					m += 3;
					name += `.${word(m)}`;
				}
			} else m = line(k);
			open.push({ name: name && under(scope(), name), from: k, does: false });
			k = m;
		} else if (w === "def") {
			const from = fresh(k) || !word(b) ? k : b;
			let m = n;
			if (is(after(m), ".") && start[after(m)] === end[m]) m = after(after(m));
			if (two(m + 1, "::") && start[m + 1] === end[m]) m += 3;
			let name = word(m);
			let past = after(m);
			if (!name) {
				while (past < count && start[past] === end[past - 1] && !is(past, "(")) past++;
				name = text.slice(start[m]!, end[past - 1]!);
			} else if (is(past, "=") && start[past] === end[m] && (is(past + 1, "(") || word(past + 1))) {
				name += "=";
				past++;
			}
			const full = under(scope(), name);
			const args = is(past, "(") ? after(jump(past)) : past;
			if (is(args, "=") && !fresh(args)) {
				const last = line(args);
				found(full, start[from]!, end[last]!);
				k = last;
			} else {
				open.push({ name: full, from, does: true });
				k = is(past, "(") ? jump(past) : before(past);
			}
		} else if (/^(if|unless|case|begin|while|until|for)$/.test(w)) {
			if (!begins) continue;
			loop = /^(while|until|for)$/.test(w);
			open.push({ name: "", from: k, does: false });
		} else if (w === "do") {
			// "while x do" has one end, not two.
			if (loop) loop = false;
			else open.push({ name: "", from: k, does: false });
		} else if (w === "end") {
			const o = open.pop();
			if (o?.name) found(o.name, start[o.from]!, end[k]!);
		} else if (
			/^[A-Z]/.test(w) &&
			fresh(k) &&
			is(n, "=") &&
			!/[=>~]/.test(text[end[n]!] ?? "") &&
			!open.some((o) => o.does)
		) {
			settle();
			constant = { name: under(scope(), w), from: k, last: line(n), depth: open.length };
		}
	}
	settle();
	// Without its "end" the file is broken or we misread it. Better nothing than a wrong span.
}

export function shell(t: Tokens, found: Found): void {
	const { kind, start, end } = t;
	const { count, skip, is, word, after, before, jump, fresh } = reader(t);
	const body = (k: number) => (is(k, "{") || is(k, "(") ? jump(k) : -1);
	const block = (from: number, to: number, scope: string) => {
		for (let k = skip(from); k < to; k = after(k)) {
			const starts = fresh(k) || is(before(k), ";") || is(before(k), "{");
			const w = word(k);
			if (!starts || !w) continue;
			let name = w;
			let m = after(k);
			if (w === "function" && word(m)) {
				name = word(m);
				m = after(m);
				if (is(m, "(")) m = after(jump(m));
			} else if (is(m, "(") && is(after(m), ")") && !w.includes("=")) m = after(jump(m));
			else m = -1;
			const last = m < 0 ? -1 : body(m);
			if (last > 0) {
				found(under(scope, name), start[k]!, end[last]!);
				block(m + 1, last, under(scope, name));
				k = last;
				continue;
			}
			if (scope) continue;
			let v = k;
			while (/^(export|readonly|declare|typeset|local|-\w+)$/.test(word(v)) && !fresh(after(v))) v = after(v);
			const set = /^([A-Za-z_]\w*)\+?=/.exec(word(v))?.[1];
			if (!set) continue;
			let stop = v;
			for (let n = after(jump(stop)); n < count && !fresh(n) && !is(n, ";"); n = after(jump(stop))) stop = n;
			// PORT=1 node server.js sets it for that command only.
			const alone = v !== k || touching(v, jump(stop));
			if (alone) found(set, start[k]!, end[jump(stop)]!);
			k = jump(stop);
		}
	};
	const touching = (from: number, to: number) => {
		for (let m = from + 1; m <= to; m++)
			if ((kind[m] === WORD || kind[m] === STRING) && start[m]! > end[m - 1]!) {
				let depth = 0;
				for (let p = from; p < m; p++)
					if (is(p, "(")) depth++;
					else if (is(p, ")")) depth--;
				if (depth <= 0) return false;
			}
		return true;
	};
	block(0, count, "");
}
