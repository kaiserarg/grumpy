import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "playwright/test";

const freePort = () =>
	new Promise<number>((resolve) => {
		const server = createServer().listen(0, () => {
			const { port } = server.address() as { port: number };
			server.close(() => resolve(port));
		});
	});

// Playwright reads this file again in every worker, which must find the same server.
process.env.E2E_PORT ??= String(await freePort());
process.env.E2E_STRIPE_PORT ??= String(await freePort());
process.env.E2E_STATE ??= mkdtempSync(join(tmpdir(), "e2e-"));

const baseURL = `http://localhost:${process.env.E2E_PORT}`;
const chromium = {
	browserName: "chromium",
	launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
} as const;

export default defineConfig({
	testDir: ".",
	outputDir: "../../test-results",
	fullyParallel: true,
	workers: 4,
	timeout: 60_000,
	globalTimeout: 10 * 60_000,
	expect: { timeout: 10_000 },
	reporter: process.env.CI ? [["list"], ["github"]] : "list",
	use: { baseURL, trace: "retain-on-failure", screenshot: "only-on-failure" },
	projects: [
		{ name: "desktop", use: { ...chromium, viewport: { width: 1280, height: 800 } } },
		{
			name: "phone",
			use: { ...chromium, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
		},
	],
	webServer: {
		command: "node test/browser/serve.mjs",
		cwd: "../..",
		url: baseURL,
		timeout: 90_000,
		stderr: "pipe",
		gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
	},
});
