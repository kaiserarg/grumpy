import { cleanUp } from "./cleanup";
import app from "./index";

export default {
	fetch: app.fetch,
	scheduled: (_controller, env) => cleanUp(env.DB),
} satisfies ExportedHandler<Env>;
