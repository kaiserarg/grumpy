// When a quota's window starts and ends, on the person's clock. Pure.
import type { Span } from "../../shared/quota.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** About how long each lasts. Real days, weeks and months differ, and `windowAt` gives those. */
export const spanMs: Record<Span, number> = {
	minute: MINUTE,
	"5h": 5 * HOUR,
	day: DAY,
	week: 7 * DAY,
	month: 30 * DAY,
};

type Local = { year: number; month: number; day: number; hour: number; minute: number; second: number };

const formats = new Map<string, Intl.DateTimeFormat>();
function local(at: number, zone: string): Local {
	let format = formats.get(zone);
	if (!format) {
		format = new Intl.DateTimeFormat("en-US", {
			timeZone: zone,
			calendar: "gregory",
			numberingSystem: "latn",
			hourCycle: "h23",
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
			second: "numeric",
		});
		formats.set(zone, format);
	}
	const found = Object.fromEntries(format.formatToParts(at).map((part) => [part.type, Number(part.value)]));
	return found as Local;
}

const asUtc = (t: Local) => Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
const offset = (at: number, zone: string) => asUtc(local(at, zone)) - Math.floor(at / 1000) * 1000;

/**
 * The moment a clock in `zone` shows this. `wall` is that reading as if it were UTC, so it can be counted with.
 * A time that daylight saving skips becomes the moment it skips to; one that comes twice is the first.
 */
function instant(wall: number, zone: string): number {
	const before = wall - offset(wall - DAY, zone);
	if (before + offset(before, zone) === wall) return before;
	const after = wall - offset(wall + DAY, zone);
	return after + offset(after, zone) === wall ? after : before;
}

/** The boundary `n` spans after `wall`. Counts on the calendar, so 09:00 stays 09:00 and the 31st becomes the 30th. */
function step(wall: number, span: "day" | "week" | "month", n: number): number {
	if (span !== "month") return wall + n * spanMs[span];
	const from = new Date(wall);
	const first = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + n, 1));
	const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
	return first.getTime() + (Math.min(from.getUTCDate(), days) - 1) * DAY + (wall % DAY);
}

export type Window = {
	start: number /** Null: it rolls, and use leaves it bit by bit. */;
	end: number | null;
};

/**
 * `anchor` is any moment the quota resets, past or future. Days, weeks and months repeat from it on the calendar.
 * A 5-hour window isn't on a grid (providers start one at the first use after the last), so its anchor only holds
 * until that moment, and after it the window rolls.
 */
export function windowAt(span: Span, anchor: number | null, now: number, zone: string): Window {
	if (span === "minute" || span === "5h") {
		if (anchor !== null && now < anchor && anchor - now <= spanMs[span])
			return { start: anchor - spanMs[span], end: anchor };
		return { start: now - spanMs[span], end: null };
	}
	let base: number;
	if (anchor !== null) base = anchor + offset(anchor, zone);
	else {
		const { year, month, day } = local(now, zone);
		base = Date.UTC(year, month - 1, span === "month" ? 1 : day);
		// Weeks start on Monday.
		if (span === "week") base -= ((new Date(base).getUTCDay() + 6) % 7) * DAY;
	}
	// Start at or before the right one, whatever the lengths of the months between, and walk up to it.
	const gone = now + offset(now, zone) - base;
	let n = Math.floor(gone / (span === "month" ? (gone < 0 ? 28 : 31) * DAY : spanMs[span])) - 1;
	while (instant(step(base, span, n + 1), zone) <= now) n++;
	return { start: instant(step(base, span, n), zone), end: instant(step(base, span, n + 1), zone) };
}

/** "at 14:05", "tomorrow at 09:00", "Thursday at 09:00", "3 January at 00:00" */
export function sayWhen(at: number, now: number, zone: string): string {
	const then = local(at, zone);
	const two = (n: number) => String(n).padStart(2, "0");
	const time = `at ${two(then.hour)}:${two(then.minute)}`;
	const midnight = (t: Local) => Date.UTC(t.year, t.month - 1, t.day);
	const days = (midnight(then) - midnight(local(now, zone))) / DAY;
	if (days === 0) return time;
	if (days === 1) return `tomorrow ${time}`;
	const name = (options: Intl.DateTimeFormatOptions) =>
		new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options }).format(midnight(then));
	return days > 1 && days < 7
		? `${name({ weekday: "long" })} ${time}`
		: `${then.day} ${name({ month: "long" })} ${time}`;
}

/** What a clock in `zone` shows: "02:30". */
export function clockAt(at: number, zone: string): string {
	const { hour, minute } = local(at, zone);
	return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** The next moment after `now` when it is `clock` on one of `days`, where 1 is Monday: `nextAt("12345", "02:30", …)`. */
export function nextAt(days: string, clock: string, now: number, zone: string): number {
	const { year, month, day } = local(now, zone);
	const [hour, minute] = clock.split(":").map(Number) as [number, number];
	for (let ahead = 0; ahead <= 8; ahead++) {
		const date = Date.UTC(year, month - 1, day + ahead);
		if (!days.includes(String(new Date(date).getUTCDay() || 7))) continue;
		const at = instant(date + hour * HOUR + minute * MINUTE, zone);
		if (at > now) return at;
	}
	throw new Error(`No day in "${days}".`);
}
