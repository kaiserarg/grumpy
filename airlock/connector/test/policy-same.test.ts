import { expect, it } from "vitest";
import { canonical, type Json } from "../../src/gate/canonical.ts";
import { evaluate, join } from "../../src/gate/evaluate.ts";
import { KINDS, type Operation, operationSchema } from "../../src/gate/operations.ts";
import { OUTCOMES, type Policy, policySchema } from "../../src/gate/policy.ts";

/** Numbers that look random and are the same every time, so a failure can be found again. */
function generator(seed: number) {
	let state = seed;
	const next = () => {
		state = (state + 0x6d2b79f5) | 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
	};
	const below = (n: number) => Math.floor(next() * n);
	const pick = <T>(from: readonly T[]) => from[below(from.length)] as T;
	const some = <T>(from: readonly T[]) => Array.from({ length: 1 + below(3) }, () => pick(from));
	const maybe = <T>(make: () => T) => (next() < 0.35 ? make() : undefined);
	return { below, pick, some, maybe };
}

const PATHS = ["/srv/app/a.txt", "/srv/app", "/srv/x/../y", "/etc/shadow", "/var/log/é.log", "/"];
const PATTERNS = ["/srv/**", "/srv/*", "/**/*.txt", "/var/log/*", "/srv/a**", "etc", "/**"];
const TABLES = ["shop/public.orders", "shop/*.*", "*/public.*", "blog/public.users", "orders"];
const NAMES = ["orders", "users", "a.b"];
const CONTAINERS = ["web", "db", "0123456789ab"];

const STRICT = { run: 0, approve: 1, never: 2 };

it("6: 10,000 cases get the same answer after the trip between service and server", () => {
	const { below, pick, some, maybe } = generator(108);
	const kinds = Object.keys(KINDS);
	const policy = (): Policy =>
		policySchema.parse({
			version: 1,
			rules: Array.from({ length: below(5) }, (_, i) => ({
				id: `rule ${i}`,
				outcome: pick(OUTCOMES),
				kinds: maybe(() => some([...kinds, "file.*", "database.*", "container.*"])),
				paths: maybe(() => some(PATTERNS)),
				tables: maybe(() => some(TABLES)),
				containers: maybe(() => some(["web", "d*", "*"])),
				maxRows: maybe(() => below(1001)),
				hours: maybe(() => ({ from: below(24), to: below(24) })),
				critical: below(4) === 0,
			})),
		});
	const operation = (): Operation => {
		const target = {
			path: pick(PATHS),
			container: pick(CONTAINERS),
			database: pick(["shop", "blog"]),
			table: { schema: pick(["public", "other"]), name: pick(NAMES) },
			where: [{ column: "id", is: "=", value: below(100) }],
		};
		const rest = {
			find: "a",
			replace: "",
			set: { a: "1.5" },
			rows: [{ a: 1 }],
			sql: "select 1",
			operationId: "op",
		};
		return operationSchema.parse({ kind: pick(kinds), content: "é\n", ...target, ...rest });
	};
	const trip = <T>(value: T): T => JSON.parse(canonical(value as Json));

	const seen: Record<string, number> = {};
	for (let i = 0; i < 10_000; i++) {
		const [server, service, asked] = [policy(), policy(), operation()];
		const facts = {
			now: Date.UTC(2026, 0, 1, below(24)),
			rows: pick([null, 0, below(1001), 1000, 1001, 5000]),
		};
		const here = join(server, service, asked, facts);
		const there = join(trip(server), trip(service), operationSchema.parse(trip(asked)), facts);
		expect(there, `case ${i}`).toEqual(here);

		const alone = [evaluate(server, asked, facts), evaluate(service, asked, facts)];
		const strictest = Math.max(...alone.map((decision) => STRICT[decision.outcome]));
		expect(STRICT[here.outcome], `case ${i}`).toBe(strictest);
		expect(here.critical, `case ${i}`).toBe(
			here.outcome === "approve" && alone.some((decision) => decision.critical),
		);
		seen[here.outcome] = (seen[here.outcome] ?? 0) + 1;
	}
	// The cases are worth something only if every answer comes up often.
	for (const outcome of OUTCOMES) expect(seen[outcome], outcome).toBeGreaterThan(500);
});
