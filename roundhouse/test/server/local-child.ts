// Stands in for a hub that gets killed: starts a server, says its number, and waits.
import { runFolder, startServer } from "../../src/server/engines/server.ts";

const [server, model, home] = process.argv.slice(2) as [string, string, string];
const started = await startServer({ server, model, folder: runFolder(home) });
await started.ready;
console.log(started.pid);
setInterval(() => {}, 1000);
