import { COMMENT, LINE, MARK, type Tokens, WORD } from "./lex.ts";

/** Small questions about tokens, by index. Comments and preprocessor lines are stepped over. */
export type Reader = ReturnType<typeof reader>;
export function reader(t: Tokens) {
	const { text, kind, start, end, pair, breaks } = t;
	const count = kind.length;
	const aside = (k: number) => kind[k] === COMMENT || kind[k] === LINE;
	const skip = (k: number) => {
		while (k < count && aside(k)) k++;
		return k;
	};
	const back = (k: number) => {
		while (k >= 0 && aside(k)) k--;
		return k;
	};
	const is = (k: number, mark: string) =>
		k >= 0 &&
		k < count &&
		kind[k] === MARK &&
		end[k]! - start[k]! === mark.length &&
		text.startsWith(mark, start[k]!);
	const word = (k: number) => (k >= 0 && k < count && kind[k] === WORD ? text.slice(start[k]!, end[k]!) : "");
	const after = (k: number) => skip(k + 1);
	const before = (k: number) => back(k - 1);
	/** From an opening bracket to its closing one. */
	const jump = (k: number) => (pair[k]! > k ? Math.min(pair[k]!, count - 1) : k);
	/** Two marks that make one operator, as "=>" or "::". */
	const two = (k: number, marks: string) =>
		is(k, marks[0]!) && is(k + 1, marks[1]!) && start[k + 1] === end[k];
	/** Whether a line break stands between k and what comes before it. */
	const fresh = (k: number) => {
		if (k >= count) return true;
		for (let m = k; m >= 0; m--) {
			if (breaks[m]) return true;
			if (m < k && !aside(m)) return false;
			if (m > 0 && !aside(m - 1)) return false;
		}
		return true;
	};
	/** At "<": the token after the matching ">", or k itself when it isn't a list of types. */
	const types = (k: number, to: number) => {
		if (!is(k, "<")) return k;
		let depth = 0;
		for (let m = k; m < to; m++) {
			if (is(m, "<")) depth++;
			else if (is(m, ">") && !is(m - 1, "=") && !is(m - 1, "-")) {
				if (--depth === 0) return after(m);
			} else if (is(m, ";") || is(m, "}") || is(m, ")")) return k;
			else m = jump(m);
		}
		return k;
	};
	return { count, skip, back, is, word, after, before, jump, two, fresh, types };
}
/** "a" in "Scope" is "Scope.a". */
export const under = (scope: string, name: string) => (scope ? `${scope}.${name}` : name);
