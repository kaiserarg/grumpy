import { createInterface } from "node:readline/promises";
import { serve } from "@hono/node-server";
import { app } from "./app.ts";
import { applyRestore } from "./backup.ts";
import { boardOf } from "./board/board.ts";
import { startRepeats } from "./board/repeats.ts";
import { startEngines } from "./engines/follow.ts";
import { signInPath } from "./guard.ts";
import { homeFolder, openHub } from "./hub.ts";
import { startNotices } from "./notices/notices.ts";
import { startProviders } from "./providers/health.ts";
import { settleHolds } from "./quota/holds.ts";
import { startLogs } from "./quota/logs.ts";
import { isFree, isRoundhouse, nextFree, openBrowser, whoHas } from "./start.ts";

/** Set while developing: Vite has the page, and nobody wants a new tab after every change. */
const developing = process.env.ROUNDHOUSE_PAGE;
const wanted = Number(process.env.PORT ?? 4100);
if (!Number.isInteger(wanted) || wanted < 1 || wanted > 65535) {
	console.error(`PORT is "${process.env.PORT}". It has to be a number from 1 to 65535.`);
	process.exit(1);
}
const port = (await isFree(wanted)) ? wanted : await another(wanted);

// Only now: with the port ours, no other hub should be using this database.
const restored = applyRestore(homeFolder());
if (restored)
	console.log(
		`\n  Restored ${restored.from}.${restored.kept ? ` What was there before is kept as ${restored.kept}.` : ""}`,
	);
const hub = openHub();
startProviders(hub);
startLogs(hub);
const server = serve({ fetch: app(hub).fetch, port, hostname: "127.0.0.1" }, () => {
	settleHolds(hub); // once we have the port, no other hub is using this database
	startNotices(hub); // before the board, so that nothing it does is missed
	boardOf(hub).start();
	startRepeats(hub);
	void startEngines(hub).catch((error) => console.error(error)); // the same: it stops builds left behind
	const link = `${developing ?? `http://127.0.0.1:${port}`}${signInPath(hub)}`;
	const opened = !developing && openBrowser(link);
	console.log(
		`\n  Roundhouse is running${opened ? ", and your browser should open" : ""}. This link signs one browser in, once:\n  ${link}\n\n  Ctrl+C stops it.\n`,
	);
});

for (const name of ["SIGINT", "SIGTERM"] as const) {
	process.once(name, async () => {
		server.close();
		await hub.close();
		process.exit(0);
	});
}

/** The port is taken. Says by what, and offers the next one. */
async function another(taken: number): Promise<number> {
	if (!developing && (await isRoundhouse(taken))) {
		// It reads the same database, so a link made here works there.
		const other = openHub();
		const link = `http://127.0.0.1:${taken}${signInPath(other)}`;
		await other.close();
		openBrowser(link);
		console.log(`\n  Roundhouse is already running. This link signs one browser in, once:\n  ${link}\n`);
		process.exit(0);
	}
	const by = await whoHas(taken);
	const next = await nextFree(taken);
	console.log(`\n  Port ${taken} is taken${by ? ` by ${by}` : ""}.`);
	if (!next || developing) process.exit(1);
	if (process.stdin.isTTY && process.stdout.isTTY) {
		const ask = createInterface({ input: process.stdin, output: process.stdout });
		const said = await ask.question(`  Use ${next} instead? [Y/n] `).catch(() => "n");
		ask.close();
		if (/^(y(es)?)?$/i.test(said.trim())) return next;
		process.exit(1);
	}
	console.log(`  Start it on another one: PORT=${next} pnpm start\n`);
	process.exit(1);
}
