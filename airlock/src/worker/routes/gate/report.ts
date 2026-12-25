import { Hono } from "hono";
import type { OperationRecord } from "../../../gate/records";
import { PLANS } from "../../../shared/plans";
import { makeReport, monthRange, type Report } from "../../../shared/report";
import { planOf } from "../../billing";
import { gateOf } from "../../gate/stub";
import { type AppEnv, fail } from "../../http";

const BATCH = 1000;
/** More than this in a month is too much to read in one request. */
const BATCHES = 20;

/** What agents did in a month, to print for a client. */
export const report = new Hono<AppEnv>();

report.get("/", async (c) => {
	const plan = await planOf(c.env.DB, c.var.workspaceId);
	if (!plan.report) {
		const names = PLANS.filter((p) => p.report).map((p) => p.name);
		return fail(409, `Reports come with the ${names.join(" and ")} plan.`);
	}
	const month = c.req.query("month") ?? "";
	const range = monthRange(month);
	if (!range) return fail(400, "Give a month, such as 2026-12");
	const serverId = c.req.query("serverId") || undefined;
	const gate = gateOf(c.var.workspaceId);
	const operations: OperationRecord[] = [];
	for (let batch = 0; ; batch++) {
		if (batch === BATCHES) {
			return fail(409, "That month has too much in it. Choose one server instead of all.");
		}
		const before = operations.at(-1)?.id;
		const found = await gate.list({ ...range, serverId, before, limit: BATCH });
		operations.push(...found);
		if (found.length < BATCH) break;
	}
	return c.json<Report>(makeReport(month, operations));
});
