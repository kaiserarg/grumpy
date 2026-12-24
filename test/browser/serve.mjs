// Serves the built app with an empty database of its own, for `pnpm e2e`.
// Settings: E2E_PORT, and E2E_STATE, a folder that is deleted at the end.
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { createBuilder, preview } from "vite";

const { E2E_PORT, E2E_STATE } = process.env;

execFileSync("pnpm", ["db:local", "--persist-to", `${E2E_STATE}/db`], { stdio: "pipe" });
await (await createBuilder({ logLevel: "warn" })).buildApp();
process.on("exit", () => rmSync(E2E_STATE, { recursive: true, force: true }));
await preview({
	logLevel: "warn",
	preview: { port: Number(E2E_PORT), strictPort: true },
});
