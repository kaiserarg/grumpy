// Where a quota will stand, from how it was used lately. Pure.
import type { Forecast } from "../../shared/quota.ts";

const HOUR = 3_600_000;

export type Burn = {
	now: number;
	amount: number;
	/** In the window now, with what is held for running requests. */
	used: number;
	/** Null: it rolls. */
	end: number | null;
	/** Milliseconds. */
	span: number;
	/** Use at moments up to now, oldest first; may go back before the window started. */
	uses: { at: number; amount: number }[];
	/** How many requests those are. */
	requests: number;
};

/** Below these, a guess would be noise: a twentieth of the span has to have passed since the first use. */
const enoughRequests = 5;
const enoughOfSpan = 1 / 20;

/** Units per millisecond. What happened a fifth of a span ago counts half as much as what happens now. */
function rate({ now, span, uses }: Burn, since: number): number {
	const half = span / 5;
	const weight = (age: number) => 2 ** (-Math.max(0, age) / half);
	const seen = uses.reduce((sum, use) => sum + use.amount * weight(now - use.at), 0);
	// The same weights over all the time since the first use, quiet hours included.
	const time = (half / Math.LN2) * (1 - weight(now - since));
	return seen / time;
}

export function forecast(burn: Burn): Forecast {
	const { now, amount, used, end, span, uses } = burn;
	const since = uses.find((use) => use.amount > 0)?.at;
	if (since === undefined || burn.requests < enoughRequests || now - since < span * enoughOfSpan)
		return { known: false };
	const perMs = rate(burn, since);
	const perHour = perMs * HOUR;
	if (end !== null) {
		const expected = used + perMs * (end - now);
		const runsOut = used >= amount ? now : now + (amount - used) / perMs;
		return {
			known: true,
			perHour,
			expected,
			runsOutAt: runsOut < end ? new Date(runsOut).toISOString() : null,
		};
	}
	// Rolling: what is in it now leaves as it gets a span old, while new use comes in.
	const steps = 50;
	const inside = uses.filter((use) => use.at > now - span);
	let expected = used;
	let runsOut: number | null = used >= amount ? now : null;
	let next = 0;
	let gone = 0;
	for (let i = 1; i <= steps; i++) {
		const ahead = (span * i) / steps;
		while (next < inside.length && inside[next]!.at <= now + ahead - span) gone += inside[next++]!.amount;
		const then = Math.max(0, used - gone) + perMs * ahead;
		expected = Math.max(expected, then);
		if (then >= amount) runsOut ??= now + ahead;
	}
	return {
		known: true,
		perHour,
		expected,
		runsOutAt: runsOut === null ? null : new Date(runsOut).toISOString(),
	};
}

const clamp = (n: number) => Math.min(1, Math.max(0, n));
const smooth = (from: number, to: number, x: number) => {
	const t = clamp((x - from) / (to - from));
	return t * t * (3 - 2 * t);
};

/**
 * 0 plenty left, 1 used up. It is the share by which use has to shrink for what is left to last until the reset,
 * with a tenth to spare, so it rises days ahead and without jumps. The last tenth of a quota counts by itself.
 */
export function pressureOf(amount: number, used: number, rolls: boolean, ahead: Forecast): number {
	const near = smooth(0.9, 1, used / amount);
	if (!ahead.known || used >= amount) return near;
	const margin = 1.1;
	const shrink = rolls
		? ahead.expected > used
			? 1 - amount / (ahead.expected * margin)
			: 0
		: 1 - (amount - used) / ((ahead.expected - used) * margin || Number.MIN_VALUE);
	return Math.max(near, clamp(shrink));
}

/** The last quarter before a reset, and at least three tenths would be lost. */
export const spareOf = (
	amount: number,
	used: number,
	start: number,
	end: number,
	now: number,
	ahead: Forecast,
) => (end - now) / (end - start) <= 0.25 && (ahead.known ? ahead.expected : used) <= amount * 0.7;
