import type { Context } from "hono";
import { hashToken } from "./crypto";
import { type AppEnv, fail } from "./http";

const MINUTE = 60_000;

/**
 * Who a request comes from, for limits. One IPv6 customer has a whole /64 to pick addresses from,
 * so those count as one.
 */
export function address(c: Context<AppEnv>) {
	const ip = c.req.header("cf-connecting-ip") ?? "local";
	if (!ip.includes(":")) return ip;
	const [start = "", end] = ip.split("::");
	const head = start.split(":").filter(Boolean);
	const tail = end?.split(":").filter(Boolean) ?? [];
	const zeros = Array<string>(Math.max(0, 8 - head.length - tail.length)).fill("0");
	return [...head, ...zeros, ...tail]
		.slice(0, 4)
		.map((part) => part.toLowerCase().replace(/^0+(?=.)/, ""))
		.join(":");
}

type Limit = { key: string; max: number; minutes: number };

/**
 * Counts one try against each limit, and gives the minutes to wait when any of them is used up, or 0. A try that one limit
 * refuses doesn't count for the ones after it, so put the limit on one visitor before the limit
 * that everyone shares: then one visitor can't use that up.
 */
export async function minutesToWait(c: Context<AppEnv>, ...limits: Limit[]): Promise<number> {
	const now = Date.now();
	const keys = await Promise.all(limits.map(({ key }) => hashToken(key)));
	const rows = await c.env.DB.batch<{ count: number; expires_at: number }>(
		limits.map(({ minutes }, i) => {
			const earlier = limits.slice(0, i).map(({ max }, j) => ({ key: keys[j], max }));
			return c.env.DB.prepare(
				`INSERT INTO tries (key, count, expires_at) SELECT ?1, 1, ?2
				 WHERE NOT EXISTS (
					SELECT 1 FROM json_each(?4) AS earlier JOIN tries ON tries.key = earlier.value ->> 'key'
					WHERE tries.count > earlier.value ->> 'max' AND tries.expires_at > ?3)
				 ON CONFLICT (key) DO UPDATE SET
					count = CASE WHEN expires_at <= ?3 THEN 1 ELSE count + 1 END,
					expires_at = CASE WHEN expires_at <= ?3 THEN ?2 ELSE expires_at END
				 RETURNING count, expires_at`,
			).bind(keys[i], now + minutes * MINUTE, now, JSON.stringify(earlier));
		}),
	);
	const waits = limits.map(({ max }, i) => {
		const row = rows[i]?.results[0];
		return row && row.count > max ? Math.ceil((row.expires_at - now) / MINUTE) : 0;
	});
	return Math.max(...waits);
}

/** Counts one try, like `minutesToWait`. Answers 429 when a limit is used up. */
export async function countTry(c: Context<AppEnv>, ...limits: Limit[]) {
	const wait = await minutesToWait(c, ...limits);
	if (!wait) return;
	const hours = Math.round(wait / 60);
	const time = wait === 1 ? "a minute" : wait < 90 ? `${wait} minutes` : `${hours} hours`;
	fail(429, `Too many tries. Wait ${time} and try again.`);
}

/** Takes back one try, for one that turned out to be right. */
export async function forgiveTry(c: Context<AppEnv>, ...limits: Limit[]) {
	await c.env.DB.batch(
		await Promise.all(
			limits.map(async ({ key }) =>
				c.env.DB.prepare("UPDATE tries SET count = max(count - 1, 0) WHERE key = ?").bind(
					await hashToken(key),
				),
			),
		),
	);
}

/**
 * Limits wrong passwords. Call it before checking the password, and `right()` when it was correct.
 * - One address on one account: 10. It comes first, so that alone can't use up the account's limit.
 * - One address over all accounts: 50. Only wrong tries count, so a shared office isn't locked out.
 * - One account from everywhere: 100 an hour, for attackers with many addresses.
 */
export async function passwordTry(c: Context<AppEnv>, email: string) {
	const from = address(c);
	const limits = [
		{ key: `password:${from}:${email}`, max: 10, minutes: 15 },
		{ key: `password:from:${from}`, max: 50, minutes: 15 },
		{ key: `password:for:${email}`, max: 100, minutes: 60 },
	];
	await countTry(c, ...limits);
	return { right: () => forgiveTry(c, ...limits) };
}
