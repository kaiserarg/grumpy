import type { Plan } from "../../src/gate/messages.ts";

/**
 * Text for a terminal. Whatever comes from files, tables or the service could hold codes that move the
 * cursor or hide text, and so show something else than what gets approved. Those are spelled out.
 */
export const plain = (text: string) =>
	text.replace(
		/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Default_Ignorable_Code_Point}]/gu,
		(c) => `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`,
	);

/** A key's short name in groups of four, as the app shows it, so that people can compare the two. */
export const grouped = (key: string) => key.match(/.{1,4}/g)?.join(" ") ?? "";

const linesOf = (text: string | null) => (text === null ? [] : text.split("\n"));

/** The lines that go and come. What is the same at the start and end is only counted. */
function fileLines(before: string | null, after: string | null) {
	const old = linesOf(before);
	const next = linesOf(after);
	let start = 0;
	while (start < old.length && start < next.length && old[start] === next[start]) start++;
	let end = 0;
	while (
		end < old.length - start &&
		end < next.length - start &&
		old[old.length - 1 - end] === next[next.length - 1 - end]
	)
		end++;
	const same = (count: number) =>
		count ? [`    (${count === 1 ? "1 line stays" : `${count} lines stay`} the same)`] : [];
	return [
		...same(start),
		...old.slice(start, old.length - end).map((line) => `  - ${plain(line)}`),
		...next.slice(start, next.length - end).map((line) => `  + ${plain(line)}`),
		...same(end),
	];
}

const cell = (value: string | null | undefined) => (value == null ? "NULL" : plain(value));

function previewLines({ preview }: Plan): string[] {
	if (preview.type === "look") return ["Nothing changes. It only looks."];
	if (preview.type === "container") {
		const { name, image, from, to } = preview;
		return [`Container ${plain(name)} (${plain(image)}): ${plain(from)} -> ${plain(to)}`];
	}
	if (preview.type === "file") {
		const { path, before, after, mode } = preview;
		const what = before === null ? "New file" : after === null ? "Deletes" : "Changes";
		return [
			`${what} ${plain(path)}${mode ? ` (mode ${plain(mode)})` : ""}`,
			...fileLines(before, after),
		];
	}
	const { table, columns, changes, more } = preview;
	const whole = (row: (string | null)[]) =>
		columns.map((column, at) => `${plain(column)}=${cell(row[at])}`).join(", ");
	return [
		`Table ${plain(table)}`,
		...changes.flatMap(({ before, after }) => [
			...(before ? [`  - ${whole(before)}`] : []),
			...(after ? [`  + ${whole(after)}`] : []),
		]),
		...(more ? [`  and ${more} more rows that aren't shown`] : []),
	];
}

/** A whole plan, for whoever approves it on the server. */
export function planLines(plan: Plan): string[] {
	return [
		plain(plan.summary),
		`Operation ${plain(plan.operationId)}, planned ${new Date(plan.createdAt).toISOString()}`,
		`Why it waits: ${plain(plan.decision.reason)}`,
		plan.undoable ? "It can be undone, as long as nobody changes it since." : "It can't be undone.",
		"",
		"Asked for:",
		...JSON.stringify(plan.operation, null, 2)
			.split("\n")
			.map((line) => `  ${plain(line)}`),
		"",
		...previewLines(plan),
	];
}
