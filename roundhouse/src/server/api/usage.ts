import { type Context, Hono } from "hono";
import { stream } from "hono/streaming";
import { By, Filter, Measure, Range, type UsageAnswer } from "../../shared/usage.ts";
import type { Hub } from "../hub.ts";
import { before, csv, overTime, requestDetail, requests, rightNow, spent, totals } from "../quota/report.ts";

const wrong = { error: "The hub doesn't know one of these filters." };
const filterOf = (c: Context) =>
	Filter.safeParse(Object.fromEntries(Object.entries(c.req.query()).filter(([, value]) => value !== "")));

export const usageRoutes = (hub: Hub) =>
	new Hono()
		.get("/now", (c) => c.json(rightNow(hub)))
		.get("/over-time", (c) => {
			const range = Range.safeParse(c.req.query("range") ?? "month");
			const by = By.safeParse(c.req.query("by") ?? "model");
			const measure = Measure.safeParse(c.req.query("measure") ?? "paid");
			if (!range.success || !by.success || !measure.success) return c.json(wrong, 400);
			const answer: UsageAnswer = {
				...overTime(hub, range.data, by.data, measure.data),
				totals: totals(hub, range.data),
				before: before(hub, range.data),
				spent: spent(hub, range.data, by.data, measure.data),
			};
			return c.json(answer);
		})
		.get("/requests", (c) => {
			const filter = filterOf(c);
			if (!filter.success) return c.json(wrong, 400);
			return c.json(requests(hub, filter.data, c.req.query("before") ?? null, 50));
		})
		.get("/requests/:id", (c) => {
			const found = requestDetail(hub, Number(c.req.param("id")));
			return found ? c.json(found) : c.json({ error: "There is no such request." }, 404);
		})
		.get("/export.csv", (c) => {
			const filter = filterOf(c);
			if (!filter.success) return c.json(wrong, 400);
			c.header("content-type", "text/csv; charset=utf-8");
			c.header(
				"content-disposition",
				`attachment; filename="roundhouse-usage-${hub.now().toISOString().slice(0, 10)}.csv"`,
			);
			return stream(c, async (out) => {
				for (const chunk of csv(hub, filter.data)) {
					if (out.aborted) return;
					await out.write(chunk);
				}
			});
		});
