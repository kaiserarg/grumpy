import { expect, test } from "vitest";
import { sayWhen, windowAt } from "../../src/server/quota/windows.ts";
import type { Span } from "../../src/shared/quota.ts";

const at = (text: string) => Date.parse(text);
const iso = (n: number | null) => (n === null ? null : new Date(n).toISOString().slice(0, 16));

test.each<[string, Span, string | null, string, string, string, string | null]>([
	// why, span, anchor, now, zone, start, end
	[
		"a day in Stockholm",
		"day",
		null,
		"2026-06-10T12:00Z",
		"Europe/Stockholm",
		"2026-06-09T22:00",
		"2026-06-10T22:00",
	],
	[
		"23 hours when spring comes",
		"day",
		null,
		"2026-03-29T12:00Z",
		"Europe/Stockholm",
		"2026-03-28T23:00",
		"2026-03-29T22:00",
	],
	[
		"25 hours when autumn comes",
		"day",
		null,
		"2026-10-25T12:00Z",
		"Europe/Stockholm",
		"2026-10-24T22:00",
		"2026-10-25T23:00",
	],
	[
		"a midnight that is skipped (Santiago)",
		"day",
		null,
		"2026-09-06T12:00Z",
		"America/Santiago",
		"2026-09-06T04:00",
		"2026-09-07T03:00",
	],
	[
		"the day before it",
		"day",
		null,
		"2026-09-05T12:00Z",
		"America/Santiago",
		"2026-09-05T04:00",
		"2026-09-06T04:00",
	],
	[
		"a midnight that comes twice (Havana)",
		"day",
		null,
		"2026-11-01T12:00Z",
		"America/Havana",
		"2026-11-01T04:00",
		"2026-11-02T05:00",
	],
	[
		"half-hour zones",
		"day",
		null,
		"2026-06-10T18:29Z",
		"Asia/Kolkata",
		"2026-06-09T18:30",
		"2026-06-10T18:30",
	],
	[
		"the first moment of a day is in it",
		"day",
		null,
		"2026-06-10T18:30Z",
		"Asia/Kolkata",
		"2026-06-10T18:30",
		"2026-06-11T18:30",
	],
	[
		"a week starts on Monday",
		"week",
		null,
		"2026-12-27T12:00Z",
		"UTC",
		"2026-12-21T00:00",
		"2026-12-28T00:00",
	],
	[
		"a week over the change of clocks",
		"week",
		null,
		"2026-03-27T12:00Z",
		"Europe/Stockholm",
		"2026-03-22T23:00",
		"2026-03-29T22:00",
	],
	["a month", "month", null, "2026-02-14T12:00Z", "America/New_York", "2026-02-01T05:00", "2026-03-01T05:00"],
	["December", "month", null, "2026-12-31T23:59Z", "UTC", "2026-12-01T00:00", "2027-01-01T00:00"],
	[
		"a week from a known reset keeps its hour",
		"week",
		"2026-03-26T08:00Z",
		"2026-03-30T12:00Z",
		"Europe/Stockholm",
		"2026-03-26T08:00",
		"2026-04-02T07:00",
	],
	[
		"a reset still ahead",
		"week",
		"2026-06-18T07:00Z",
		"2026-06-10T12:00Z",
		"UTC",
		"2026-06-04T07:00",
		"2026-06-11T07:00",
	],
	[
		"a month from the 31st",
		"month",
		"2026-01-31T09:00Z",
		"2026-03-01T12:00Z",
		"UTC",
		"2026-02-28T09:00",
		"2026-03-31T09:00",
	],
	[
		"years after the anchor",
		"month",
		"2016-01-31T09:00Z",
		"2026-05-15T12:00Z",
		"UTC",
		"2026-04-30T09:00",
		"2026-05-31T09:00",
	],
	[
		"years before it",
		"month",
		"2036-01-15T09:00Z",
		"2026-05-15T08:00Z",
		"UTC",
		"2026-04-15T09:00",
		"2026-05-15T09:00",
	],
	["5 hours roll", "5h", null, "2026-06-10T12:00Z", "UTC", "2026-06-10T07:00", null],
	[
		"5 hours with a known end",
		"5h",
		"2026-06-10T13:00Z",
		"2026-06-10T12:00Z",
		"UTC",
		"2026-06-10T08:00",
		"2026-06-10T13:00",
	],
	[
		"and roll once it has passed",
		"5h",
		"2026-06-10T11:00Z",
		"2026-06-10T12:00Z",
		"UTC",
		"2026-06-10T07:00",
		null,
	],
])("%s", (_why, span, anchor, now, zone, start, end) => {
	const window = windowAt(span, anchor && at(anchor) ? at(anchor!) : null, at(now), zone);
	expect([iso(window.start), iso(window.end)]).toEqual([start, end]);
});

test("windows follow each other without a gap, and hold their moment, through a year in odd zones", () => {
	for (const zone of [
		"Europe/Stockholm",
		"America/Santiago",
		"Australia/Lord_Howe",
		"Africa/Casablanca",
		"UTC",
	])
		for (const span of ["day", "week", "month"] as const)
			for (const anchor of [null, at("2026-01-31T02:30Z")]) {
				let window = windowAt(span, anchor, at("2026-01-01T12:00Z"), zone);
				while (window.end! < at("2027-01-05T00:00Z")) {
					const next = windowAt(span, anchor, window.end!, zone);
					expect(iso(next.start), `${zone} ${span}`).toBe(iso(window.end));
					expect(windowAt(span, anchor, window.end! - 1, zone)).toEqual(window);
					window = next;
				}
			}
});

test("says when on the person's clock", () => {
	const now = at("2026-12-25T22:30Z"); // 23:30 in Stockholm
	const say = (text: string) => sayWhen(at(text), now, "Europe/Stockholm");
	expect(say("2026-12-25T22:45Z")).toBe("at 23:45");
	expect(say("2026-12-25T23:00Z")).toBe("tomorrow at 00:00");
	expect(say("2026-12-28T08:00Z")).toBe("Monday at 09:00");
	expect(say("2027-01-31T23:00Z")).toBe("1 February at 00:00");
});

test("in every kind of zone, windows follow each other without a gap or an overlap", () => {
	// Half-hour changes, quarter hours, a day that never was (Apia, 30 December 2011), changes at midnight.
	const zones = [
		"UTC",
		"Europe/Stockholm",
		"America/New_York",
		"America/St_Johns",
		"America/Havana",
		"America/Santiago",
		"Asia/Kolkata",
		"Asia/Kathmandu",
		"Asia/Tehran",
		"Australia/Lord_Howe",
		"Pacific/Chatham",
		"Pacific/Apia",
		"Pacific/Kiritimati",
	];
	const hours = { day: [22, 49], week: [143, 170], month: [27 * 24, 31 * 24 + 25] } as const;
	let seed = 11;
	const next = (below: number) => {
		seed = (seed * 48_271) % 2_147_483_647;
		return Math.floor((seed / 2_147_483_647) * below);
	};
	const from = at("2011-01-01T00:00Z");
	const moment = () => from + next(20 * 365 * 24 * 60) * 60_000;
	for (let round = 0; round < 3000; round++) {
		const zone = zones[next(zones.length)]!;
		const span = (["day", "week", "month"] as const)[next(3)]!;
		const now = moment();
		const anchor = next(2) ? moment() : null;
		const why = `${span} at ${iso(now)} in ${zone}, reset ${iso(anchor)}`;
		const { start, end } = windowAt(span, anchor, now, zone);
		expect(start, why).toBeLessThanOrEqual(now);
		expect(end!, why).toBeGreaterThan(now);
		expect(windowAt(span, anchor, start, zone), why).toEqual({ start, end });
		expect(windowAt(span, anchor, end! - 1, zone), why).toEqual({ start, end });
		expect(windowAt(span, anchor, end!, zone).start, why).toBe(end);
		const long = (end! - start) / 3_600_000;
		expect(long, why).toBeGreaterThanOrEqual(hours[span][0]);
		expect(long, why).toBeLessThanOrEqual(hours[span][1]);
	}
});
