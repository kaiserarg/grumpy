// Screenshots to look at: node scripts/shots.ts OUT_DIR PATH [PATH ...]. Uses the browser tests' server and data.
// SIZES=phone,low takes only those.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright";

const [out = "shots", ...paths] = process.argv.slice(2);
const port = Number(process.env.PORT ?? 4180);
mkdirSync(out, { recursive: true });
spawnSync("node_modules/.bin/vite", ["build", "--logLevel", "warn"], { stdio: "inherit" });
const server = spawn(process.execPath, ["test/browser/server.ts"], {
	env: { ...process.env, PORT: String(port) },
	stdio: "inherit",
});
try {
	for (let i = 0; i < 50 && !(await fetch(`http://127.0.0.1:${port}/`).catch(() => null)); i++)
		await wait(100);
	const browser = await chromium.launch();
	for (const [name, width, height, colorScheme] of [
		["wide", 1440, 900, "light"],
		["dark", 1440, 900, "dark"],
		["phone", 390, 844, "light"],
		["low", 1280, 720, "light"],
		["zoom", 720, 450, "light"], // 1440 wide at 200%
	] as const) {
		if (process.env.SIZES && !process.env.SIZES.split(",").includes(name)) continue;
		const page = await browser.newPage({ viewport: { width, height }, colorScheme });
		await page.goto(`http://127.0.0.1:${port}/test-sign-in`);
		if (paths.some((path) => path.startsWith("memory")))
			await page.request.get(`http://127.0.0.1:${port}/test-memory`);
		for (const path of paths) {
			await page.goto(`http://127.0.0.1:${port}/${path}`);
			await wait(700);
			await page.screenshot({ path: `${out}/${path.replaceAll("/", "-")}-${name}.png` });
		}
	}
	await browser.close();
} finally {
	server.kill();
}
