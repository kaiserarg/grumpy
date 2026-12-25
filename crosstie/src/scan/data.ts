import type { Tokens } from "./lex.ts";
import { reader, under } from "./read.ts";
import type { Found } from "./symbols.ts";

const DEEPEST = 40;
const bare = (key: string) => (/^(["']).*\1$/s.test(key) ? key.slice(1, -1) : key);

export function json(t: Tokens, found: Found): void {
	const { text, start, end } = t;
	const { count, skip, is, after, before, jump } = reader(t);
	const object = (open: number, scope: string, depth: number) => {
		if (depth > DEEPEST) return;
		for (let k = after(open); k < jump(open); ) {
			let stop = k;
			while (stop < jump(open) && !is(stop, ",")) stop = after(jump(stop));
			if (is(after(k), ":")) {
				const name = under(scope, bare(text.slice(start[k]!, end[k]!)));
				found(name, start[k]!, end[before(stop)]!);
				if (is(after(after(k)), "{")) object(after(after(k)), name, depth + 1);
			}
			k = after(stop);
		}
	};
	const first = skip(0);
	if (first < count && is(first, "{")) object(first, "", 0);
}

export function toml(t: Tokens, found: Found): void {
	const { text, start, end } = t;
	const { count, skip, is, after, before, jump, fresh } = reader(t);
	/** a.b."c d", with the token after it. */
	const key = (k: number, to: number): [string, number] => {
		const parts: string[] = [];
		let m = k;
		let piece = "";
		for (; m < to && !is(m, "=") && !is(m, "]"); m = after(m)) {
			if (is(m, ".")) {
				parts.push(bare(piece));
				piece = "";
			} else piece += text.slice(start[m]!, end[m]!);
		}
		parts.push(bare(piece));
		return [parts.join("."), m];
	};
	const inline = (open: number, scope: string, depth: number) => {
		if (depth > DEEPEST) return;
		for (let k = after(open); k < jump(open); ) {
			let stop = k;
			while (stop < jump(open) && !is(stop, ",")) stop = after(jump(stop));
			const [name, at] = key(k, stop);
			if (is(at, "=")) {
				found(under(scope, name), start[k]!, end[before(stop)]!);
				if (is(after(at), "{")) inline(after(at), under(scope, name), depth + 1);
			}
			k = after(stop);
		}
	};
	let table = "";
	let from = -1;
	let last = -1;
	const close = () => {
		if (table && from >= 0) found(table, start[from]!, end[last]!);
	};
	for (let k = skip(0); k < count; ) {
		let next = after(jump(k));
		while (next < count && !fresh(next)) next = after(jump(next));
		if (is(k, "[")) {
			close();
			from = k;
			table = key(is(after(k), "[") ? after(after(k)) : after(k), next)[0];
		} else {
			const [name, at] = key(k, next);
			if (is(at, "=")) {
				found(under(table, name), start[k]!, end[before(next)]!);
				if (is(after(at), "{")) inline(after(at), under(table, name), 0);
			}
		}
		last = before(next);
		k = next;
	}
	close();
}

export function yaml(text: string, found: Found): void {
	type Open = { indent: number; name: string; from: number };
	const open: Open[] = [];
	let last = 0;
	const close = (indent: number) => {
		while (open.length && open.at(-1)!.indent >= indent) {
			const o = open.pop()!;
			if (o.name) found(o.name, o.from, last);
		}
	};
	/** A block of text ("|" or ">") goes on while lines are deeper than this. */
	let block = -1;
	for (let at = 0; at < text.length; ) {
		const stop = text.indexOf("\n", at);
		const to = stop < 0 ? text.length : stop;
		const line = text.slice(at, to);
		const body = line.trim();
		const indent = line.length - line.trimStart().length;
		if (body && block >= 0 && indent > block) last = at + line.trimEnd().length;
		else if (body && !body.startsWith("#")) {
			block = -1;
			if (body === "---" || body === "...") close(-1);
			else {
				// "- name: x" has its keys inside a list: they have no name of their own to go by.
				const item = body === "-" || body.startsWith("- ");
				close(item ? indent + 1 : indent);
				const key =
					/^("(?:[^"\\]|\\.)*"|'[^']*'|[^\s#"'[\]{},&*!|>%@`-][^#]*?|-[^\s#][^#]*?|<<)\s*:(?=\s|$)/.exec(
						body,
					)?.[1];
				if (item) {
					if (!open.length || open.at(-1)!.indent < indent || open.at(-1)!.name) {
						// A list may stand at the same depth as the key it belongs to.
						open.push({ indent: indent + 0.5, name: "", from: at });
					}
				} else if (key && !open.some((o) => !o.name)) {
					const scope = open.at(-1)?.name ?? "";
					open.push({ indent, name: under(scope, bare(key)), from: at + indent });
				}
				if (/(^|\s)[|>][+-]?\d?[+-]?(\s+#.*)?$/.test(body)) block = indent;
				last = at + line.trimEnd().length;
			}
		}
		at = to + 1;
	}
	close(-1);
}

export function markdown(text: string, found: Found): void {
	type Open = { level: number; name: string; from: number };
	const open: Open[] = [];
	let last = 0;
	let fence = "";
	let before = { text: "", at: 0 };
	const heading = (level: number, title: string, from: number) => {
		while (open.length && open.at(-1)!.level >= level) {
			const o = open.pop()!;
			found(o.name, o.from, Math.min(last, from));
		}
		const plain = title
			.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
			.replace(/[`*]|(?<!\w)_|_(?!\w)/g, "")
			.trim();
		if (!plain) return;
		// The title of the document goes without saying.
		const scope = open.findLast((o) => o.level > 1)?.name;
		open.push({ level, name: scope ? `${scope} > ${plain}` : plain, from });
	};
	let front = text.startsWith("---\n");
	for (let at = 0; at < text.length; ) {
		const stop = text.indexOf("\n", at);
		const to = stop < 0 ? text.length : stop;
		const line = text.slice(at, to);
		const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
		if (front) {
			if (at > 0 && line.trim() === "---") front = false;
		} else if (fence) {
			if (mark?.startsWith(fence) && line.trim() === mark) fence = "";
		} else if (mark) fence = mark;
		else {
			const atx = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/.exec(line);
			const under = /^ {0,3}(=+|-+)[ \t]*$/.exec(line)?.[1];
			if (atx) heading(atx[1]!.length, atx[2] ?? "", at);
			else if (under && before.text.trim() && !/^\s*([-*+>|#]|\d+\.)/.test(before.text))
				heading(under[0] === "=" ? 1 : 2, before.text.trim(), before.at);
		}
		if (line.trim()) last = at + line.trimEnd().length;
		before = { text: fence ? "" : line, at };
		at = to + 1;
	}
	while (open.length) {
		const o = open.pop()!;
		found(o.name, o.from, last);
	}
}
