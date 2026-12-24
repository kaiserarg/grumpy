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

/** Counts one try against each limit. Answers 429 when any of them is used up. */
export async function countTry(c: Context<AppEnv>, ...limits: Limit[]) {
	const now = Date.now();
	const rows = await c.env.DB.batch<{ count: number; expires_at: number }>(
		await Promise.all(
			limits.map(async ({ key, minutes }) =>
				c.env.DB.prepare(
					`INSERT INTO tries (key, count, expires_at) VALUES (?1, 1, ?2)
					 ON CONFLICT (key) DO UPDATE SET
						count = CASE WHEN expires_at <= ?3 THEN 1 ELSE count + 1 END,
						expires_at = CASE WHEN expires_at <= ?3 THEN ?2 ELSE expires_at END
					 RETURNING count, expires_at`,
				).bind(await hashToken(key), now + minutes * MINUTE, now),
			),
		),
	);
	const waits = limits.map(({ max }, i) => {
		const row = rows[i]?.results[0];
		return row && row.count > max ? Math.ceil((row.expires_at - now) / MINUTE) : 0;
	});
	const wait = Math.max(...waits);
	if (wait === 1) fail(429, "Too many tries. Wait a minute and try again.");
	if (wait) fail(429, `Too many tries. Wait ${wait} minutes and try again.`);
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
 * - One address on one account: 10. Runs first, so that alone can't use up the account's limit.
 * - One address over all accounts: 50. Only wrong tries count, so a shared office isn't locked out.
 * - One account from everywhere: 100 an hour, for attackers with many addresses.
 */
export async function passwordTry(c: Context<AppEnv>, email: string) {
	const from = address(c);
	const pair = { key: `password:${from}:${email}`, max: 10, minutes: 15 };
	const wide = [
		{ key: `password:from:${from}`, max: 50, minutes: 15 },
		{ key: `password:for:${email}`, max: 100, minutes: 60 },
	];
	await countTry(c, pair);
	await countTry(c, ...wide);
	return { right: () => forgiveTry(c, pair, ...wide) };
}
