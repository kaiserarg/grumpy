// Every /api route. A subject has its own file; this one only joins them.
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Hub } from "../hub.ts";
import { approvals } from "./approvals.ts";
import { appRoutes } from "./apps.ts";
import { boardRoutes } from "./board.ts";
import { chat } from "./chat.ts";
import { engineRoutes } from "./engines.ts";
import { events } from "./events.ts";
import { files } from "./files.ts";
import { logRoutes } from "./logs.ts";
import { memoryRoutes } from "./memory.ts";
import { modelRoutes } from "./models.ts";
import { noticeRoutes } from "./notices.ts";
import { overviewRoutes } from "./overview.ts";
import { quotaRoutes } from "./quotas.ts";
import { repeatRoutes } from "./repeats.ts";
import { routing } from "./routing.ts";
import { settingsRoutes } from "./settings.ts";
import { usageRoutes } from "./usage.ts";
import { viewRoutes } from "./views.ts";

/** Enough for every form on the page. Only a conversation takes pictures, and has a limit of its own. */
const usual = bodyLimit({
	maxSize: 2 * 1024 * 1024,
	onError: (c) => c.json({ error: "That is too much to send at once." }, 413),
});

export const api = (hub: Hub) =>
	new Hono()
		.use((c, next) =>
			c.req.path.startsWith("/api/chat/") || c.req.path === "/api/chat" ? next() : usual(c, next),
		)
		.route("/events", events(hub))
		.route("/models", modelRoutes(hub))
		.route("/chat", chat(hub))
		.route("/files", files(hub))
		.route("/apps", appRoutes(hub))
		.route("/routing", routing(hub))
		.route("/memory", memoryRoutes(hub))
		.route("/views", viewRoutes(hub))
		.route("/notices", noticeRoutes(hub))
		.route("/quotas", quotaRoutes(hub))
		.route("/settings", settingsRoutes(hub))
		.route("/usage", usageRoutes(hub))
		.route("/approvals", approvals(hub))
		.route("/logs", logRoutes(hub))
		.route("/board", boardRoutes(hub))
		.route("/overview", overviewRoutes(hub))
		.route("/repeats", repeatRoutes(hub))
		.route("/engines", engineRoutes(hub));

export type Api = ReturnType<typeof api>;
