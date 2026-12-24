import { refreshOverdue } from "./billing";
import { cleanUp } from "./cleanup";
import { deliver } from "./email";
import { front } from "./front";
import app from "./index";

const DAILY = "17 4 * * *";

export default {
	fetch: (request, env, context) =>
		new URL(request.url).pathname === "/" ? front(request, env) : app.fetch(request, env, context),
	/** The schedules are in cloudflare.config.ts. */
	scheduled: async ({ cron }, env) => {
		if (cron === DAILY) {
			await cleanUp(env.DB);
			await refreshOverdue(env);
		} else await deliver(env);
	},
} satisfies ExportedHandler<Env>;
