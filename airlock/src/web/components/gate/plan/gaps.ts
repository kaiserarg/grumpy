import type { Plan } from "../../../../gate/messages";

const count = new Intl.NumberFormat("en");
export const amount = (n: number, one: string, many = `${one}s`) =>
	`${count.format(n)} ${n === 1 ? one : many}`;

/** What the server leaves in place of something that looked like a secret: connector/src/secrets.ts. */
const HIDDEN = /\[hidden(?: \d+)?: looks like /;
const holdsHidden = (texts: (string | null | undefined)[]) =>
	texts.some((text) => text && HIDDEN.test(text));

const markers = (text: string | null) =>
	text?.match(/\[hidden(?: \d+)?: looks like [^\]]*\]/g) ?? [];
/** Whether every hidden part of the new file was in the old one, in the same order. */
const onlyKnown = ({ before, after }: { before: string | null; after: string | null }) =>
	markers(before).join() === markers(after).join();

/** Whether the server hid something that looked like a secret, anywhere in the preview. */
export const hidesSecrets = ({ preview }: Plan) => HIDDEN.test(JSON.stringify(preview));

/**
 * What the plan itself says it leaves out, as sentences. Someone who approves must know that they
 * haven't seen this, because no page can show it to them.
 */
export function gapsIn({ operation, preview, before, after, rows }: Plan): string[] {
	const gaps: string[] = [];
	const written =
		preview.type === "file"
			? [preview.after]
			: preview.type === "rows"
				? preview.changes.flatMap(({ after }) => after ?? [])
				: [];
	// Changing part of a file leaves its secrets as they are. What looks new is worth saying.
	const known = operation.kind === "file.edit" && preview.type === "file" && onlyKnown(preview);
	if (holdsHidden(written) && !known) {
		gaps.push("Some of what will be written looks like a secret, so it is hidden here.");
	}
	if (preview.type === "file") {
		if (preview.before === null && before !== null) {
			gaps.push("What is in the file now can't be shown.");
		}
		if (preview.after === null && after !== null) {
			gaps.push("What will be in the file can't be shown.");
		}
		if (
			operation.kind === "file.write" &&
			preview.after !== null &&
			preview.after !== operation.content
		) {
			gaps.push("The new content shown here isn't exactly what will be written.");
		}
	}
	if (preview.type === "rows") {
		if (preview.more > 0) gaps.push(`${amount(preview.more, "more row")} not shown.`);
		const known = preview.changes.length + preview.more;
		if (rows !== null && rows !== known) {
			gaps.push(`The server counted ${amount(rows, "row")}, but describes ${count.format(known)}.`);
		}
	}
	return gaps;
}
