import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { APPROVAL_TIME } from "../../src/gate/messages.ts";
import { approvedLocally, approveLocally, folders, isPaused } from "../src/local.ts";

const me = process.getuid?.() ?? 0;
const make = async () => {
	const base = await mkdtemp(join(tmpdir(), "airlock-local-"));
	return folders({ AIRLOCK_CONFIG: base, AIRLOCK_STATE: base });
};
const plan = { operationId: "op1", planHash: "a".repeat(64), now: 1_000_000 };

it("holds for one plan, for five minutes", async () => {
	const at = await make();
	expect(await approvedLocally(at, plan, me)).toBe(false);
	await approveLocally(at, plan);
	expect(await approvedLocally(at, plan, me)).toBe(true);
	expect(await approvedLocally(at, { ...plan, planHash: "b".repeat(64) }, me)).toBe(false);
	expect(await approvedLocally(at, { ...plan, operationId: "op2" }, me)).toBe(false);
	const late = { ...plan, now: plan.now + APPROVAL_TIME };
	expect(await approvedLocally(at, { ...late, now: late.now - 1 }, me)).toBe(true);
	expect(await approvedLocally(at, late, me)).toBe(false);
});
it("counts only when nobody but the owner could have written it", async () => {
	const at = await make();
	await approveLocally(at, plan);
	expect(await approvedLocally(at, plan, me + 1)).toBe(false);
	await chmod(at.local, 0o777);
	expect(await approvedLocally(at, plan, me)).toBe(false);
});
it("refuses ids that would leave the folder", async () => {
	const at = await make();
	await expect(approveLocally(at, { ...plan, operationId: "../x" })).rejects.toThrow("id");
	expect(await approvedLocally(at, { ...plan, operationId: "../x" }, me)).toBe(false);
});
it("sees a pause at once", async () => {
	const at = await make();
	expect(isPaused(at)).toBe(false);
	await writeFile(at.pausedFile, "");
	expect(isPaused(at)).toBe(true);
});
