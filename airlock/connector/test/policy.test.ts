import { describe, expect, it } from "vitest";
import { evaluate, join, joinUndo, policyHash, policyProblems } from "../../src/gate/evaluate.ts";
import { type OperationInput, operationSchema } from "../../src/gate/operations.ts";
import { matchesName, matchesPath, normalizePath } from "../../src/gate/paths.ts";
import { PROTECTED_PATHS, policySchema, type ruleSchema } from "../../src/gate/policy.ts";

type RuleInput = (typeof ruleSchema)["_zod"]["input"];
const policy = (...rules: Omit<RuleInput, "id">[]) =>
	policySchema.parse({ version: 1, rules: rules.map((rule, i) => ({ id: `r${i}`, ...rule })) });
const op = (input: OperationInput) => operationSchema.parse(input);
const at = (hour: number) => Date.UTC(2026, 0, 5, hour, 30);
const facts = (rows: number | null = null, hour = 12) => ({ now: at(hour), rows });
const NONE = policy();

const write = (path: string) => op({ kind: "file.write", path, content: "x" });
const read = (path: string) => op({ kind: "file.read", path });
const update = (name = "orders", schema = "public", database = "shop") =>
	op({
		kind: "database.update",
		database,
		table: { schema, name },
		where: [{ column: "id", is: "=", value: 1 }],
		set: { status: "paid" },
	});
const query = (sql: string, database = "shop") => op({ kind: "database.read", database, sql });
const outcome = (...args: Parameters<typeof evaluate>) => evaluate(...args).outcome;

it("a rule about writing a file holds for changing a part of it, but not the other way round", () => {
	const edit = op({ kind: "file.edit", path: "/srv/app/a", find: "a", replace: "b" });
	for (const wanted of ["never", "run"] as const) {
		expect(outcome(policy({ outcome: wanted, kinds: ["file.write"] }), edit, facts())).toBe(wanted);
		const only = policy({ outcome: wanted, kinds: ["file.edit"] });
		expect(outcome(only, edit, facts())).toBe(wanted);
		expect(outcome(only, write("/srv/app/a"), facts())).toBe("approve");
	}
});

describe("acceptance", () => {
	it("1: the service says run and the server's file says never, so it never runs", () => {
		const server = policy({ outcome: "never", kinds: ["file.*"], paths: ["/srv/app/**"] });
		const service = policy({ outcome: "run" });
		const decision = join(server, service, write("/srv/app/a"), facts());
		expect(decision).toMatchObject({ outcome: "never", ruleId: "r0" });
		expect(join(service, server, write("/srv/app/a"), facts()).outcome).toBe("never");
	});
	it("3: without a rule, a change waits and a look runs", () => {
		expect(evaluate(NONE, write("/srv/app/a"), facts())).toMatchObject({
			outcome: "approve",
			ruleId: null,
		});
		expect(outcome(NONE, read("/srv/app/a"), facts())).toBe("run");
	});
	it("4: up to 50 rows runs, 51 waits, and so does a number nobody has counted", () => {
		const rules = policy({ outcome: "run", kinds: ["database.update"], maxRows: 50 });
		expect(join(rules, rules, update(), facts(50)).outcome).toBe("run");
		expect(join(rules, rules, update(), facts(51)).outcome).toBe("approve");
		expect(join(rules, rules, update(), facts(null)).outcome).toBe("approve");
		// The service alone can't loosen what the server's file says.
		expect(join(NONE, rules, update(), facts(50)).outcome).toBe("approve");
	});
	it("4: 50 rows is for an hour, and the reason says when they are used up", () => {
		const rules = policy({ outcome: "run", kinds: ["database.update"], maxRows: 50 });
		const after = (rows: number, rowsLately: number) =>
			join(rules, rules, update(), { ...facts(rows), rowsLately });
		expect(after(20, 30).outcome).toBe("run");
		expect(after(21, 30)).toMatchObject({
			outcome: "approve",
			reason: expect.stringContaining("30 did"),
		});
		// A change that is too large by itself has the usual reason.
		expect(after(51, 30).reason).toBe("Changes wait for a person");
		// It never makes a rule that restricts apply less.
		const strict = policy({ outcome: "approve", critical: true, maxRows: 50 });
		expect(evaluate(strict, update(), { ...facts(20), rowsLately: 40 }).critical).toBe(true);
	});
	it("5: 1,204 rows is refused whatever the rules say, with the limit in the reason", () => {
		for (const rules of [NONE, policy({ outcome: "run" })]) {
			const decision = evaluate(rules, update(), facts(1204));
			expect(decision.outcome).toBe("never");
			expect(decision.reason).toContain("1,204");
			expect(decision.reason).toContain("1,000");
		}
		expect(outcome(NONE, update(), facts(1000))).toBe("approve");
		expect(outcome(NONE, update(), facts(Number.NaN))).toBe("never");
	});
});

describe("rules", () => {
	it("the strictest one wins, in any order", () => {
		const run = { outcome: "run" as const };
		const wait = { outcome: "approve" as const, paths: ["/srv/**"] };
		const no = { outcome: "never" as const, paths: ["/srv/secret/**"] };
		for (const rules of [policy(run, wait, no), policy(no, wait, run)]) {
			expect(outcome(rules, write("/opt/a"), facts())).toBe("run");
			expect(outcome(rules, write("/srv/a"), facts())).toBe("approve");
			expect(outcome(rules, write("/srv/secret/a"), facts())).toBe("never");
		}
	});
	it("critical holds if any matching rule on either side says so", () => {
		const critical = policy({ outcome: "approve", critical: true });
		const plain = policy({ outcome: "approve" });
		for (const [a, b] of [
			[critical, plain],
			[plain, critical],
			[critical, policy({ outcome: "run" })],
		] as const) {
			const decision = join(a, b, write("/srv/a"), facts());
			expect(decision).toMatchObject({ outcome: "approve", critical: true });
		}
		const refused = join(critical, policy({ outcome: "never" }), write("/srv/a"), facts());
		expect(refused).toMatchObject({ outcome: "never", critical: false });
	});
	it("a family names its kinds and no others", () => {
		const rules = policy({ outcome: "never", kinds: ["file.*"] });
		expect(outcome(rules, read("/srv/a"), facts())).toBe("never");
		expect(outcome(rules, op({ kind: "host.info" }), facts())).toBe("run");
	});
	it("a rule with paths and tables covers both, and nothing else", () => {
		const rules = policy({ outcome: "never", paths: ["/srv/**"], tables: ["shop/*.*"] });
		expect(outcome(rules, write("/srv/a"), facts())).toBe("never");
		expect(outcome(rules, update(), facts(1))).toBe("never");
		expect(outcome(rules, op({ kind: "container.stop", container: "web" }), facts())).toBe(
			"approve",
		);
	});
	it("hours are UTC, leave out the last, and can go past midnight", () => {
		const night = policy({ outcome: "never", hours: { from: 22, to: 6 } });
		const day = policy({ outcome: "never", hours: { from: 9, to: 17 } });
		const refused = (rules: typeof night) =>
			[0, 5, 6, 8, 9, 16, 17, 21, 22, 23].filter(
				(hour) => outcome(rules, write("/srv/a"), facts(null, hour)) === "never",
			);
		expect(refused(night)).toEqual([0, 5, 22, 23]);
		expect(refused(day)).toEqual([9, 16]);
	});
	it("undo always waits: no rule lets it run, and one can forbid it", () => {
		const undo = op({ kind: "undo", operationId: "op1" });
		expect(outcome(policy({ outcome: "run" }), undo, facts())).toBe("approve");
		expect(outcome(policy({ outcome: "never", kinds: ["undo"] }), undo, facts())).toBe("never");
	});
	it("undo is judged as what it undoes, too", () => {
		const undo = operationSchema.parse({ kind: "undo", operationId: "op1" });
		if (undo.kind !== "undo") throw new Error("Not an undo");
		const undoing = (rules: typeof NONE) => [
			joinUndo(rules, NONE, undo, update("users"), facts(3)),
			joinUndo(NONE, rules, undo, update("users"), facts(3)),
		];
		const users = { tables: ["shop/public.users"] };
		for (const decision of undoing(policy({ outcome: "never", ...users }))) {
			expect(decision.outcome).toBe("never");
		}
		for (const decision of undoing(policy({ outcome: "approve", critical: true, ...users }))) {
			expect(decision).toMatchObject({ outcome: "approve", critical: true });
		}
		const open = policy({ outcome: "run" });
		expect(joinUndo(open, open, undo, update("users"), facts(3)).outcome).toBe("approve");
	});
	it("an insert's rows count before anyone counts them", () => {
		const rules = policy({ outcome: "run", maxRows: 1 });
		const insert = (count: number) =>
			op({
				kind: "database.insert",
				database: "shop",
				table: { name: "orders" },
				rows: Array.from({ length: count }, () => ({ a: 1 })),
			});
		expect(outcome(rules, insert(1), facts())).toBe("run");
		expect(outcome(rules, insert(2), facts())).toBe("approve");
	});
	it("an operation from a newer version is refused", () => {
		const unknown = { kind: "shell.run" } as unknown as ReturnType<typeof op>;
		expect(outcome(policy({ outcome: "run" }), unknown, facts())).toBe("never");
	});
});

describe("tables", () => {
	it("each part matches by itself, also with dots in a name", () => {
		const rules = policy({ outcome: "never", tables: ["shop/public.audit_*"] });
		expect(outcome(rules, update("audit_log"), facts(1))).toBe("never");
		expect(outcome(rules, update("orders"), facts(1))).toBe("approve");
		expect(outcome(rules, update("audit_log", "other"), facts(1))).toBe("approve");
		expect(outcome(rules, update("audit_log", "public", "blog"), facts(1))).toBe("approve");
		const loose = policy({ outcome: "run", tables: ["shop/public.a"] });
		expect(outcome(loose, update("a.b"), facts(1))).toBe("approve");
	});
	it("free SQL is refused on a database with any forbidden table, whatever it says", () => {
		const rules = policy({ outcome: "never", tables: ["shop/public.users"] });
		expect(outcome(rules, query("select 1"), facts())).toBe("never");
		expect(outcome(rules, query("select 1", "blog"), facts())).toBe("run");
		const changesOnly = policy({
			outcome: "never",
			kinds: ["database.update", "database.delete"],
			tables: ["shop/public.users"],
		});
		expect(outcome(changesOnly, query("select 1"), facts())).toBe("run");
		expect(outcome(changesOnly, update("users"), facts(1))).toBe("never");
	});
});

describe("containers", () => {
	it("an id doesn't get around a rule about a name", () => {
		const rules = policy({ outcome: "never", containers: ["db"] });
		const stop = (container: string) => op({ kind: "container.stop", container });
		expect(outcome(rules, stop("db"), facts())).toBe("never");
		expect(outcome(rules, stop("0123456789ab"), facts())).toBe("never");
		expect(outcome(rules, stop("web"), facts())).toBe("approve");
		const loose = policy({ outcome: "run", containers: ["web"] });
		expect(outcome(loose, stop("0123456789ab"), facts())).toBe("approve");
	});
});

describe("paths", () => {
	it("refuses every path with two readings, for looks too and whatever the rules", () => {
		const open = policy({ outcome: "run" });
		for (const path of [
			"/srv/../etc/shadow",
			"/srv/..",
			"/srv/./a",
			"//etc/shadow",
			"/srv//a",
			"/srv/a//",
			"/srv/a\n",
			"/srv/\u202etxt.a",
			"/srv/a\u200b",
		]) {
			expect(normalizePath(path), path).toBeNull();
			expect(outcome(open, read(path), facts()), path).toBe("never");
		}
		// The schema stops this one earlier; other callers may not have used it.
		expect(normalizePath("/srv/a\0b")).toBeNull();
		expect(normalizePath("srv/a")).toBeNull();
		expect(normalizePath("/srv/..a/b...")).toBe("/srv/..a/b...");
		expect(normalizePath("/srv/a/")).toBe("/srv/a");
	});
	it("no rule opens a protected path", () => {
		const open = policy({ outcome: "run" }, { outcome: "run", paths: ["/**"] });
		for (const path of [
			"/etc/airlock",
			"/etc/airlock/policy.json",
			"/var/lib/airlock/journal/1",
			"/etc/shadow",
			"/etc/shadow-",
			"/etc/sudoers.d/x",
			"/root/.ssh/authorized_keys",
			"/home/ann/.ssh/id_ed25519",
			"/var/lib/postgresql/.ssh/id",
			"/etc/crontab",
			"/etc/ld.so.conf.d/x",
			"/etc/cron.d/job",
			"/etc/cron.d/",
			"/proc/1/environ",
		]) {
			expect(join(open, open, read(path), facts()).outcome, path).toBe("never");
			expect(join(open, open, write(path), facts()).outcome, path).toBe("never");
		}
		expect(outcome(open, write("/etc/nginx/nginx.conf"), facts())).toBe("run");
		for (const pattern of PROTECTED_PATHS) expect(normalizePath(pattern)).toBe(pattern);
	});
	it("* stays in one folder name and ** doesn't", () => {
		const yes = [
			["/srv/*", "/srv/a"],
			["/srv/*", "/srv/.env"],
			["/srv/*.log", "/srv/.log"],
			["/srv/**", "/srv"],
			["/srv/**", "/srv/a/b"],
			["/srv/**/logs/*", "/srv/logs/a"],
			["/srv/**/logs/*", "/srv/logs/logs/a/logs/b"],
			["/**", "/"],
			["/srv/a/", "/srv/a"],
		];
		const no = [
			["/srv/*", "/srv"],
			["/srv/*", "/srv/a/b"],
			["/srv/**", "/srvx"],
			["/srv/a", "/srv/A"],
			["/srv/**/logs/*", "/srv/a/logs"],
		];
		for (const [pattern = "", path = ""] of yes) {
			expect(matchesPath(pattern, path), `${pattern} ${path}`).toBe(true);
		}
		for (const [pattern = "", path = ""] of no) {
			expect(matchesPath(pattern, path), `${pattern} ${path}`).toBe(false);
		}
	});
	it("a pattern made to be slow isn't", () => {
		const started = performance.now();
		expect(matchesName(`${"*a".repeat(500)}b`, "a".repeat(1000))).toBe(false);
		expect(performance.now() - started).toBeLessThan(2000);
	});
	it("a pattern written wrong restricts more, never less", () => {
		for (const pattern of ["srv/a", "/srv/../etc", "/srv/a**"]) {
			expect(outcome(policy({ outcome: "never", paths: [pattern] }), read("/x"), facts())).toBe(
				"never",
			);
			expect(outcome(policy({ outcome: "run", paths: [pattern] }), write("/x"), facts())).toBe(
				"approve",
			);
		}
	});
});

describe("policySchema", () => {
	it("refuses a misspelled limit, which would make a rule hold for everything", () => {
		const parse = (rule: object) =>
			policySchema.safeParse({ version: 1, rules: [{ id: "a", outcome: "run", ...rule }] }).success;
		expect(parse({ paths: ["/srv/**"], hours: { from: 1, to: 2 } })).toBe(true);
		expect(parse({ path: ["/srv/**"] })).toBe(false);
		expect(parse({ kind: ["file.*"] })).toBe(false);
		expect(parse({ hours: { from: 1, to: 2, zone: "CET" } })).toBe(false);
	});
});

describe("policyProblems", () => {
	it("is quiet about good rules and names each bad part", () => {
		expect(
			policyProblems(policy({ outcome: "never", kinds: ["file.*", "undo"], paths: ["/srv/**"] })),
		).toEqual([]);
		const problems = policyProblems(
			policy(
				{ outcome: "never", kinds: ["file.wirte", "service.*"] },
				{ outcome: "never", paths: ["srv"], tables: ["orders"] },
				{ outcome: "run", critical: true, containers: [] },
			),
		);
		expect(problems).toHaveLength(6);
	});
});

describe("policyHash", () => {
	it("ignores field order and left out defaults, and notices everything else", async () => {
		const short = { version: 1, rules: [{ id: "a", outcome: "never" }] } as never;
		const long = policySchema.parse({ rules: [{ outcome: "never", id: "a" }], version: 1 });
		expect(await policyHash(short)).toBe(await policyHash(long));
		const hashes = [policyHash(long), policyHash(NONE), policyHash(long, NONE)];
		hashes.push(policyHash(NONE, long));
		expect(new Set(await Promise.all(hashes)).size).toBe(4);
	});
});
