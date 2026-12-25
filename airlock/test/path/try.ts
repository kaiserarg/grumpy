import { type Stage, startStage } from "./stage.ts";

/** `pnpm try`: everything on this machine, until Ctrl+C. */
const port = Number(process.env.PORT ?? 5400);
const say = (text: string) => console.log(`- ${text}`);

const ending = new AbortController();
const { signal } = ending;
let stage: Stage | undefined;
for (const name of ["SIGINT", "SIGTERM"] as const) {
	process.on(name, async () => {
		if (signal.aborted) return;
		console.log("\nStopping, and deleting everything it made");
		ending.abort();
		// One that is still starting ends itself, below.
		if (!stage) return;
		await stage.stop();
		process.exit(0);
	});
}

try {
	stage = await startStage({ port, say, signal });
} catch (error) {
	if (signal.aborted) process.exit(0);
	throw error;
}
const { url, email, password, workspaceId, token, site, airlock, gate } = stage;
const settings = `${url}/w/${workspaceId}/settings/devices`;
// The connector only touches files on Linux, where it can't be tricked by a swapped folder.
const question =
	process.platform === "linux"
		? `Look at ${site}/shop.log on web-1, and mend what went wrong in the shop database.`
		: "On web-1, 37 orders in the shop database are stuck in pending. Set them to paid.";

console.log(`
Everything runs on this machine, with a made-up shop. Don't point it at a real server.

1. Open ${settings}
   Email     ${email}
   Password  ${password}
   Then pair this browser. It is accepted on the "server" by itself here. For a real server you
   would type that command there.

2. Give an agent the door. For Claude Code:
   claude mcp add --transport http airlock-try ${url}/mcp --header "Authorization: Bearer ${token}"

3. Ask it: "${question}"
   Then look at ${url}/w/${workspaceId}/approvals

Ctrl+C stops everything and deletes it.
`);
if (process.platform !== "linux")
	console.log("Files can't be tried here, because that needs Linux.\n");

// Stands in for the person at the server, who would compare the two fingerprints first.
const accepted = new Set<string>();
while (!signal.aborted) {
	try {
		const { devices } = await gate<{ devices: { publicKey: string; name: string }[] }>(
			"GET",
			"/devices",
		);
		for (const { publicKey, name } of devices) {
			if (accepted.has(publicKey)) continue;
			await airlock("devices", "accept", publicKey, "--name", name, "--yes");
			accepted.add(publicKey);
			console.log(`Accepted "${name}" on the server`);
		}
	} catch (error) {
		if (!signal.aborted) console.error("Couldn't accept a device:", (error as Error).message);
	}
	await new Promise((resolve) => setTimeout(resolve, 2000));
}
