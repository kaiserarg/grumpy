import { refreshOverdue } from "./billing";
import { cleanUp } from "./cleanup";
import { deliver } from "./email";
import app from "./index";

const DAILY = "17 4 * * *";

export default {
	fetch: app.fetch,
	/** The schedules are in cloudflare.config.ts. */
	scheduled: async ({ cron }, env) => {
		if (cron === DAILY) {
			await cleanUp(env.DB);
			await refreshOverdue(env);
		} else await deliver(env);
	},
} satisfies ExportedHandler<Env>;
