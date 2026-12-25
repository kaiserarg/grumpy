// Serves the built app with an empty database of its own, for `pnpm e2e`.
// Settings: E2E_PORT, E2E_STRIPE_PORT for the fake Stripe, and E2E_STATE, a folder that is
// deleted at the end.
import { execFileSync, spawn } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { createBuilder, preview } from "vite";

const { E2E_PORT, E2E_STRIPE_PORT, E2E_STATE } = process.env;

execFileSync("pnpm", ["db:local", "--persist-to", `${E2E_STATE}/db`], { stdio: "pipe" });
writeFileSync(
	`${E2E_STATE}/.dev.vars`,
	`ADMIN_EMAILS=boss-desktop@example.com,boss-phone@example.com
STRIPE_SECRET_KEY=sk_test_fake
STRIPE_WEBHOOK_SECRET=whsec_fake
STRIPE_ALLOW_LIVE=no
STRIPE_API_URL=http://localhost:${E2E_STRIPE_PORT}
`,
);
// Any mode but "production" lets the app read .dev.vars. The build is the same.
process.env.VITE_CONFIG_NATIVE_IGNORE_WARNING = "true";
await (await createBuilder({ logLevel: "warn", mode: "e2e" })).buildApp();
const app = `http://localhost:${E2E_PORT}`;
const stripe = spawn("node", ["test/stripe/server.ts", E2E_STRIPE_PORT, app], { stdio: "inherit" });
process.on("exit", () => {
	stripe.kill();
	rmSync(E2E_STATE, { recursive: true, force: true });
});
await preview({
	mode: "e2e",
	logLevel: "warn",
	preview: { port: Number(E2E_PORT), strictPort: true },
});
