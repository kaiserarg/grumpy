/** The heading a date goes under: Today, Yesterday, a weekday, then months. */
export function dayOf(at: string, now = new Date()): string {
	const date = new Date(at);
	const start = (one: Date) => new Date(one.getFullYear(), one.getMonth(), one.getDate()).getTime();
	const days = Math.round((start(now) - start(date)) / 86_400_000);
	if (days <= 0) return "Today";
	if (days === 1) return "Yesterday";
	if (days < 7) return date.toLocaleDateString("en-US", { weekday: "long" });
	return date.toLocaleDateString("en-US", {
		month: "long",
		year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
	});
}

/** Neighbours with the same day, in the order they come. */
export function byDay<T extends { updatedAt: string }>(list: T[], now = new Date()): [string, T[]][] {
	const groups: [string, T[]][] = [];
	for (const one of list) {
		const day = dayOf(one.updatedAt, now);
		const last = groups.at(-1);
		if (last?.[0] === day) last[1].push(one);
		else groups.push([day, [one]]);
	}
	return groups;
}
