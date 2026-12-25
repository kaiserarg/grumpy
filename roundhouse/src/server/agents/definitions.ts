// What a file defines, by reading its lines. Good enough to notice that an edit drops a function or adds it twice,
// which small models do by accident. A miss costs nothing, and a wrong guess costs one more step.

type Definition = { name: string; line: number; indent: number; text: string };

const patterns = [
	// JavaScript, TypeScript, Python, Rust, PHP, Kotlin, Swift, Ruby, C#, Java
	/^(?:(?:export|default|declare|async|pub(?:\([^)]*\))?|public|private|protected|internal|abstract|final|sealed|static|override|open|data|unsafe|const)\s+)*(?:function\*?|def|fn|fun|func|class|interface|trait|struct|enum|type|module|object)\s+(?:self\.)?([\p{L}_$][\p{L}\p{N}_$]*)/u,
	// const add = (a, b) => ..., const add = function
	/^(?:export\s+)?(?:const|let|var)\s+([\p{L}_$][\p{L}\p{N}_$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[\p{L}_$][\p{L}\p{N}_$]*\s*=>|\($)/u,
	// Go: func (s *Stack) Push(
	/^func\s+\([^)]*\)\s*([\p{L}_][\p{L}\p{N}_]*)/u,
	// Methods, and functions in C and its family: words, a name, arguments, and a brace at the end
	/^(?:[\p{L}_][\p{L}\p{N}_<>[\],.*&?:]*\s+)*[*&]*(#?[\p{L}_$][\p{L}\p{N}_$]*)\s*\([^;{}]*\)\s*(?::\s*[^{};=]+|const|noexcept|throws [\w, .]+)?\{$/u,
	// Tests go by what they say
	/^(?:test|it|describe)(?:\.\w+)?\((["'`].+?["'`]),/u,
];
const notNames = new Set(
	"if for while switch catch return function else do try with new await match loop unless until when".split(
		" ",
	),
);

export function definitions(body: string): Definition[] {
	const found: Definition[] = [];
	for (const [index, whole] of body.split("\n").entries()) {
		// Longer lines are data or made by a tool, and slow to match.
		if (whole.length > 400) continue;
		const text = whole.trim();
		if (/^(\/\/|\/?\*|#(?!\w+\s*\())/.test(text)) continue;
		for (const pattern of patterns) {
			const name = pattern.exec(text)?.[1];
			if (!name || notNames.has(name)) continue;
			found.push({ name, line: index + 1, indent: whole.length - whole.trimStart().length, text });
			break;
		}
	}
	return found;
}

/** Names that are gone, apart from those that seem to have been renamed. */
export function lost(before: string, after: string): string[] {
	const [had, has] = [definitions(before), definitions(after)];
	const names = (list: Definition[]) => new Set(list.map((one) => one.name));
	const [old, now] = [names(had), names(has)];
	const fresh = has.filter((one) => !old.has(one.name));
	const [beforeLines, afterLines] = [before.split("\n"), after.split("\n")];
	const renamed = (gone: Definition) =>
		fresh.some((one) => {
			// The same first line but for the name, or the same line below it.
			const below = (lines: string[], line: number) => lines[line]?.trim();
			const body = below(beforeLines, gone.line);
			return (
				one.text.replace(one.name, "") === gone.text.replace(gone.name, "") &&
				body === below(afterLines, one.line)
			);
		});
	return [...old].filter((name) => !now.has(name) && !had.some((one) => one.name === name && renamed(one)));
}

/** Names at the top of the file that were there once and are there twice now, with the line where they were. */
export function doubled(before: string, after: string): { name: string; line: number }[] {
	const top = (body: string) =>
		definitions(body).filter((one) => !one.indent && !/^func\s*\(|;$/.test(one.text));
	const [had, has] = [top(before), top(after)];
	const count = (list: Definition[], name: string) => list.filter((one) => one.name === name).length;
	return had
		.filter((one) => count(had, one.name) === 1 && count(has, one.name) > 1)
		.map(({ name, line }) => ({ name, line }));
}
