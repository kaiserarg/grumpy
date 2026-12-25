export type DiffLine = { sign: " " | "-" | "+"; text: string };

/** The lines that differ, by the longest common run. For pieces of code; long files are cut before they get here. */
export function diff(then: string, now: string): DiffLine[] {
	const [a, b] = [then.split("\n"), now.split("\n")];
	const longest = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			longest[i]![j] =
				a[i] === b[j] ? longest[i + 1]![j + 1]! + 1 : Math.max(longest[i + 1]![j]!, longest[i]![j + 1]!);
		}
	}
	const lines: DiffLine[] = [];
	let [i, j] = [0, 0];
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) {
			lines.push({ sign: " ", text: a[i++]! });
			j++;
		} else if (i < a.length && (j === b.length || longest[i + 1]![j]! >= longest[i]![j + 1]!)) {
			lines.push({ sign: "-", text: a[i++]! });
		} else lines.push({ sign: "+", text: b[j++]! });
	}
	return lines;
}

/** Only what changed, and a few lines around it. Null stands for lines left out. */
export function around(lines: DiffLine[], context = 3): (DiffLine | null)[] {
	const keep = lines.map((_, i) =>
		lines.slice(Math.max(0, i - context), i + context + 1).some((line) => line.sign !== " "),
	);
	const shown: (DiffLine | null)[] = [];
	lines.forEach((line, i) => {
		if (keep[i]) shown.push(line);
		else if (shown.at(-1) !== null) shown.push(null);
	});
	return shown;
}
