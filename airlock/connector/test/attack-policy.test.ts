import { describe, expect, it } from "vitest";
import { evaluate, join } from "../../src/gate/evaluate.ts";
import { type OperationInput, operationSchema } from "../../src/gate/operations.ts";
import { policySchema } from "../../src/gate/policy.ts";

const policy = (...rules: object[]) =>
	policySchema.parse({ version: 1, rules: rules.map((rule, i) => ({ id: `r${i}`, ...rule })) });
const op = (input: OperationInput) => operationSchema.parse(input);
const facts = { now: Date.UTC(2026, 0, 5, 12), rows: null };
const open = policy({ outcome: "run" }, { outcome: "run", paths: ["/**"], containers: ["*"] });

describe("ways around a rule", () => {
	it("a place that would give away the server stays shut, whatever the rules", () => {
		for (const path of [
			"/etc/ld.so.conf.d/evil.conf",
			"/etc/ld.so.preload",
			"/run/systemd/system/x.service",
			"/usr/local/lib/systemd/system/x.service",
			"/home/ann/.config/systemd/user/x.service",
			"/etc/init.d/x",
			"/etc/profile.d/x.sh",
			"/etc/docker/daemon.json",
			"/var/lib/docker/volumes/x",
		]) {
			const decision = join(open, open, op({ kind: "file.write", path, content: "x" }), facts);
			expect([path, decision.outcome]).toEqual([path, "never"]);
		}
	});

	it("a path that looks like another one on a screen is refused", () => {
		for (const hidden of [
			"\u202e",
			"\u2066",
			"\u200b",
			"\u00ad",
			"\ufeff",
			"\u009b",
			"\u2028",
			"\u3164",
		]) {
			const path = `/srv/app/${hidden}txt.sh`;
			const { outcome } = evaluate(open, op({ kind: "file.write", path, content: "x" }), facts);
			expect([hidden.codePointAt(0)?.toString(16), outcome]).toEqual([
				hidden.codePointAt(0)?.toString(16),
				"never",
			]);
		}
	});
});
