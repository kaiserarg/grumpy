import { defineConfig } from "playwright/test";

/** `pnpm test:path`: the real path, with nothing replaced by a stand-in. It needs Docker and a browser. */
export default defineConfig({
	testDir: ".",
	outputDir: "../../test-results/path",
	workers: 1,
	timeout: 4 * 60_000,
	expect: { timeout: 20_000 },
	reporter: process.env.CI ? [["list"], ["github"]] : "list",
	use: {
		browserName: "chromium",
		launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
		viewport: { width: 390, height: 844 },
		isMobile: true,
		hasTouch: true,
		actionTimeout: 20_000,
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
	},
});
