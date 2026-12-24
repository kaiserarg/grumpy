const day = new Intl.DateTimeFormat("en", { day: "numeric", month: "long", year: "numeric" });

/** "Today", "Yesterday" or the date, for headings in a list. */
export function dayName(at: number) {
	const yesterday = new Date();
	yesterday.setDate(yesterday.getDate() - 1);
	const name = day.format(at);
	if (name === day.format(new Date())) return "Today";
	return name === day.format(yesterday) ? "Yesterday" : name;
}
