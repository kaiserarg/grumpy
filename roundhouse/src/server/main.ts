import { serve } from "@hono/node-server";
import { app } from "./app.ts";
import { boardOf } from "./board/board.ts";
import { startEngines } from "./engines/follow.ts";
import { signInPath } from "./guard.ts";
import { openHub } from "./hub.ts";
import { startProviders } from "./providers/health.ts";
import { settleHolds } from "./quota/holds.ts";
import { startLogs } from "./quota/logs.ts";

const port = Number(process.env.PORT ?? 4100);
const hub = openHub();
startProviders(hub);
startLogs(hub);
const server = serve({ fetch: app(hub).fetch, port, hostname: "127.0.0.1" }, () => {
	settleHolds(hub); // once we have the port, no other hub is using this database
	boardOf(hub).start();
	void startEngines(hub).catch((error) => console.error(error)); // the same: it stops builds left behind
	const page = process.env.ROUNDHOUSE_PAGE ?? `http://127.0.0.1:${port}`;
	console.log(
		`\n  Roundhouse is running. Open this link once to sign this browser in:\n  ${page}${signInPath(hub)}\n`,
	);
});

for (const name of ["SIGINT", "SIGTERM"] as const) {
	process.once(name, async () => {
		server.close();
		await hub.close();
		process.exit(0);
	});
}
