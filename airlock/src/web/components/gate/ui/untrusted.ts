/** Control, formatting and unassigned characters, and spaces that aren't a plain one. */
const HIDDEN =
	/(?![\n\t ])[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Zs}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0\u2800]/gu;

/**
 * Text from an agent, a file or a table, with the characters that can't be seen, or that turn the
 * reading direction around, written out as `‹U+202E›`. Line ends and tabs stay.
 */
export const showHidden = (text: string) =>
	text.toWellFormed().replace(HIDDEN, (character) => {
		const code = character.codePointAt(0) as number;
		return `‹U+${code.toString(16).toUpperCase().padStart(4, "0")}›`;
	});
