import { defineConfig } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 4190);

export default defineConfig({
	testDir: ".",
	testMatch: "*.spec.ts",
	outputDir: "../../test-results",
	timeout: 20_000,
	workers: 2,
	fullyParallel: true,
	reporter: "line",
	use: { baseURL: `http://127.0.0.1:${port}` },
	webServer: {
		command: `node_modules/.bin/vite build --logLevel warn && PORT=${port} node test/browser/server.ts`,
		cwd: "../..",
		url: `http://127.0.0.1:${port}/`,
		// The build and the sample project take a while on a busy machine.
		timeout: 240_000,
		reuseExistingServer: false,
	},
});
