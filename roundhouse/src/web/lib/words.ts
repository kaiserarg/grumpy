// Numbers and times the way the whole app writes them.
const whole = new Intl.NumberFormat("en-US");

export const count = (n: number) => whole.format(Math.round(n));
/** 1.2k, 34k, 5.6M */
export const short = (n: number) =>
	n < 1000 ? count(n) : n < 1e6 ? `${trim(n / 1e3)}k` : n < 1e9 ? `${trim(n / 1e6)}M` : `${trim(n / 1e9)}B`;
const trim = (n: number) => (n < 10 ? n.toFixed(1).replace(/\.0$/, "") : String(Math.round(n)));

/** $0, <$0.01, $0.42, $1,204 */
export const money = (n: number) =>
	n === 0 ? "$0" : n < 0.01 ? "<$0.01" : n < 100 ? `$${n.toFixed(2)}` : `$${whole.format(Math.round(n))}`;

/** Not all of it is known: "$0.42+", or "unknown" when none of it is. */
export const moneyOf = ({ cost, unpriced }: { cost: number; unpriced: boolean }) =>
	unpriced ? (cost > 0 ? `${money(cost)}+` : "unknown") : money(cost);

export const bytes = (n: number) => (n < 1e9 ? `${Math.round(n / 1e6)} MB` : `${(n / 1e9).toFixed(1)} GB`);

export const duration = (ms: number) =>
	ms < 1000
		? `${Math.round(ms)} ms`
		: ms < 60_000
			? `${(ms / 1000).toFixed(1)} s`
			: ms < 3_600_000
				? `${Math.floor(ms / 60_000)} min`
				: `${Math.floor(ms / 3_600_000)} h ${Math.floor((ms % 3_600_000) / 60_000)} min`;

/** "just now", "5 min ago", "Tuesday 14:05", "3 Dec" */
export function ago(at: string, now = Date.now()) {
	const date = new Date(at);
	const gone = now - date.getTime();
	if (gone < 60_000) return "just now";
	if (gone < 3_600_000) return `${Math.floor(gone / 60_000)} min ago`;
	if (gone < 86_400_000) return `${Math.floor(gone / 3_600_000)} h ago`;
	if (gone < 6 * 86_400_000)
		return date.toLocaleString("en-US", {
			weekday: "long",
			hour: "2-digit",
			minute: "2-digit",
			hourCycle: "h23",
		});
	return date.toLocaleDateString("en-US", { day: "numeric", month: "short" });
}

const clock = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
/** When something is due: "14:05", "tomorrow 09:00", "Thu 09:00", "3 Jan" */
export function due(at: string, now = Date.now()) {
	const date = new Date(at);
	const days = (new Date(date).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000;
	const time = date.toLocaleTimeString("en-US", clock);
	if (days < 0.5) return time;
	if (days < 1.5) return `tomorrow ${time}`;
	if (days < 6.5) return `${date.toLocaleDateString("en-US", { weekday: "short" })} ${time}`;
	return `${date.getDate()} ${date.toLocaleDateString("en-US", { month: "short" })}`;
}
