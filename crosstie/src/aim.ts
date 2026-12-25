// Which part of the code a claim is about, when the claim itself leaves no doubt. "open takes a path" can only be made
// false by the signature of open, so an edit in its body is no reason to doubt it. Anything this can't read word by
// word stays tied to all that its writer named: a doubt too many costs a look, a false certainty costs trust.

/** The name of a definition, and the words of its signature, empty when it has none that we can read. */
export type Subject = { path: string; symbol: string; signature: string };

const NAME = String.raw`[\p{L}_$][\p{L}\p{N}_$.]*`;
const KIND = String.raw`(?:(?:function|method|class) )`;
const THE = String.raw`(?:(?:the|a|an) )?`;
const IS = String.raw`(?:(?:is|was|has been)(?: now)?|now)`;
const quote = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
const rule = (text: string) => new RegExp(`^${text}$`, "iu");

/** Without the marks around names, and the period. */
const plain = (claim: string) =>
	claim
		.replace(/[`"“”'‘’]/g, "")
		.replace(/\(\)/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/\.$/, "");
/** "in src/a.ts", "in the file a.ts". */
const inside = (path: string) => {
	const names = [path, path.slice(path.lastIndexOf("/") + 1)].map(quote);
	return `(?: (?:in|of|from) (?:the )?(?:(?:file|module) )?(?:${names.join("|")}))`;
};

/** Between "takes" and the end: names from the signature, and the words that go with them. */
const AROUND = new Set(
	"a an the and or then optional argument arguments parameter parameters param params no one two three four five six 1 2 3 4 5 6 first second third last named called".split(
		" ",
	),
);

/** Whether the claim says nothing but what a definition is called, where it is and what it takes. */
export function onlySignature(claim: string, { path, symbol, signature }: Subject): boolean {
	const own = symbol.split(".").at(-1)!;
	// "f" and "Class.f" both name it.
	const name = `(?:${quote(symbol)}|${quote(own)})`;
	const here = inside(path);
	const text = plain(claim);
	const old = `(?!${name}(?: |$))${NAME}`;
	const called = [
		// What something was called before is history, and stays true.
		`${THE}${KIND}?(?:(?:formerly|previously|once) )?(?:known as|called|named) ${NAME}${here}? ${IS} (?:called|named|renamed to) ${name}${here}?`,
		`${THE}${KIND}?${old}${here}? ${IS} (?:called|named|renamed to) ${name}${here}?`,
		`${THE}${KIND}?${name}(?: is| lives| is defined| is declared)${here}`,
	];
	if (called.some((form) => rule(form).test(text))) return true;
	const takes = rule(`${THE}${KIND}?${name}${here}? (?:takes|accepts) (.+)`).exec(text);
	if (!takes) return false;
	const shown = new Set(signature.toLowerCase().match(/[\p{L}\p{N}_$]+/gu));
	const words = takes[1]!.toLowerCase().match(/[\p{L}\p{N}_$]+|[^\s,]/gu)!;
	return words.every((word) => AROUND.has(word) || shown.has(word));
}

/** For "port is 8787" and "MAX in src/a.ts is 100": the name and the value. */
export function nameAndValue(claim: string, path: string): { name: string; value: string } | null {
	const form = rule(`${THE}(?:constant )?(${NAME})${inside(path)}? (?:is|=|equals|is set to) (\\S+)`);
	const [, name, value] = form.exec(plain(claim)) ?? [];
	return name && value ? { name, value } : null;
}
