import { expect, test } from "vitest";
import { type Burn, forecast, pressureOf, spareOf } from "../../src/server/quota/forecast.ts";

const HOUR = 3_600_000;
const WEEK = 168 * HOUR;
/** A week's window, `gone` hours in. `perHour` says what was used in the hour that many hours ago. */
const week = (gone: number, amount: number, perHour: (ago: number) => number): Burn => {
	const now = 1000 * WEEK;
	const uses = Array.from({ length: 168 }, (_, i) => 167.5 - i).map((ago) => ({
		at: now - ago * HOUR,
		amount: perHour(ago),
	}));
	const used = uses.filter((use) => use.at > now - gone * HOUR).reduce((sum, use) => sum + use.amount, 0);
	return { now, amount, used, end: now + (168 - gone) * HOUR, span: WEEK, uses, requests: 100 };
};
const known = (burn: Burn) => {
	const ahead = forecast(burn);
	if (!ahead.known) throw new Error("not known");
	return ahead;
};

test("a steady burn ends where it should", () => {
	const ahead = known(week(84, 1000, () => 1));
	expect(ahead.perHour).toBeCloseTo(1, 1);
	expect(ahead.expected).toBeCloseTo(168, 0);
	expect(ahead.runsOutAt).toBeNull();
});

test("says when it runs out, if that is before the reset", () => {
	const burn = week(84, 126, () => 1); // 42 left at 1 an hour
	expect((Date.parse(known(burn).runsOutAt!) - burn.now) / HOUR).toBeCloseTo(42, 0);
});

test("recent use counts more", () => {
	const faster = known(week(84, 1000, (ago) => (ago < 24 ? 4 : 1)));
	const slower = known(week(84, 1000, (ago) => (ago < 24 ? 0 : 2)));
	const mean = (24 * 4 + 144) / 168;
	expect(faster.perHour).toBeGreaterThan(mean);
	expect(slower.perHour).toBeLessThan((144 * 2) / 168);
	expect(slower.perHour).toBeGreaterThan(0);
});

test.each<[string, Partial<Burn>]>([
	["nothing was used", { uses: [] }],
	["only four requests", { requests: 4 }],
	["all of it in the last hours of a week", { uses: [{ at: 1000 * WEEK - 2 * HOUR, amount: 50 }] }],
])("not enough to tell: %s", (_why, change) => {
	expect(forecast({ ...week(84, 100, () => 1), ...change })).toEqual({ known: false });
});

test("rolling: what leaves makes room, so a steady burn stays level", () => {
	const now = 100 * WEEK;
	const uses = Array.from({ length: 50 }, (_, i) => ({ at: now - 5 * HOUR + i * 0.1 * HOUR + 1, amount: 2 }));
	const burn = { now, amount: 130, used: 100, end: null, span: 5 * HOUR, uses, requests: 50 };
	expect(known(burn).expected).toBeLessThan(115);
	expect(known(burn).runsOutAt).toBeNull();
	// All of it in the last hour: nothing leaves for four more.
	const late = uses.map((use, i) => ({ ...use, at: now - HOUR + i * 0.02 * HOUR }));
	expect(known({ ...burn, uses: late }).runsOutAt).not.toBeNull();
});

test("pressure rises early, without jumps, and only when it is needed", () => {
	const at = (perHour: number, gone = 24) => {
		const burn = week(gone, 168, () => perHour);
		return pressureOf(burn.amount, burn.used, false, forecast(burn));
	};
	expect(at(0.5)).toBe(0);
	expect(at(1.5)).toBeGreaterThan(0.2); // six days ahead
	expect(at(1.5)).toBeLessThan(0.6);
	let before = at(0.5);
	for (let perHour = 0.5; perHour < 6; perHour += 0.02) {
		const now = at(perHour);
		expect(now).toBeGreaterThanOrEqual(before - 1e-9);
		expect(now - before).toBeLessThan(0.06);
		before = now;
	}
	expect(before).toBeGreaterThan(0.95); // 144 of 168 used on the first day
	expect(pressureOf(100, 100, true, { known: false })).toBe(1);
	expect(pressureOf(100, 50, true, { known: false })).toBe(0);
});

test("spare only shortly before a reset, with a lot left", () => {
	const none = { known: false } as const;
	const spare = (used: number, gone: number) => spareOf(100, used, 0, 100, gone, none);
	expect(spare(20, 80)).toBe(true);
	expect(spare(20, 50)).toBe(false);
	expect(spare(80, 80)).toBe(false);
	expect(spareOf(100, 60, 0, 100, 80, { known: true, perHour: 1, expected: 90, runsOutAt: null })).toBe(
		false,
	);
});
