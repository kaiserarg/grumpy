import type { Plan } from "../../../../gate/messages";

const count = new Intl.NumberFormat("en");
export const amount = (n: number, one: string, many = `${one}s`) =>
	`${count.format(n)} ${n === 1 ? one : many}`;

/**
 * What the plan itself says it leaves out, as sentences. Someone who approves must know that they
 * haven't seen this, because no page can show it to them.
 */
export function gapsIn({ operation, preview, before, after, rows }: Plan): string[] {
	const gaps: string[] = [];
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
