import { refreshOverdue } from "./billing";
import { cleanUp } from "./cleanup";
import { deliver } from "./email";
import { front } from "./front";
import app from "./index";
import { mcp } from "./mcp";
import { reportError } from "./problems";

const DAILY = "17 4 * * *";

export { Gate } from "./gate/object";

export default {
	fetch: (request, env, context) => {
		const { pathname } = new URL(request.url);
		if (pathname === "/") return front(request, env);
		return (pathname === "/mcp" ? mcp : app).fetch(request, env, context);
	},
	/** The schedules are in cloudflare.config.ts. */
	scheduled: async ({ cron }, env) => {
		try {
			if (cron === DAILY) {
				await cleanUp(env.DB);
				await refreshOverdue(env);
			} else await deliver(env);
		} catch (error) {
			reportError(env.DB, `the job at ${cron}`, error as Error);
			throw error;
		}
	},
} satisfies ExportedHandler<Env>;
