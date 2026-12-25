import { Hono } from "hono";
import { NoticeChoice, PushAddress } from "../../shared/notices.ts";
import type { Hub } from "../hub.ts";
import { noticeState, send, setChoice, setPush } from "../notices/notices.ts";
import { body } from "./check.ts";

export const noticeRoutes = (hub: Hub) =>
	new Hono()
		.get("/", (c) => c.json(noticeState(hub)))
		.put("/choice", body(NoticeChoice), (c) => {
			setChoice(hub, c.req.valid("json"));
			return c.json(noticeState(hub));
		})
		.put("/push", body(PushAddress), (c) => {
			const problem = setPush(hub, c.req.valid("json"));
			return problem ? c.json({ error: problem }, 400) : c.json(noticeState(hub));
		})
		.delete("/push", (c) => {
			setPush(hub, null);
			return c.json(noticeState(hub));
		})
		/** One to try it. Its answer says how that went. */
		.post("/try", async (c) => {
			await send(
				hub,
				{ title: "Roundhouse", text: "This is what a notice looks like. You asked for one in Settings." },
				[0],
			);
			return c.json(noticeState(hub));
		});
