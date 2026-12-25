// Screenshots to look at: node scripts/shots.ts OUT_DIR PATH [PATH ...]. Uses the browser tests' server and data.
// SIZES=phone,low takes only those.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { chromium, type Request } from "playwright";

const [out = "shots", ...paths] = process.argv.slice(2);
const port = Number(process.env.PORT ?? 4180);
mkdirSync(out, { recursive: true });
spawnSync("node_modules/.bin/vite", ["build", "--logLevel", "warn"], { stdio: "inherit" });
const server = spawn(process.execPath, ["test/browser/server.ts"], {
	env: { ...process.env, PORT: String(port) },
	stdio: "inherit",
});
try {
	for (let i = 0; i < 600 && !(await fetch(`http://127.0.0.1:${port}/`).catch(() => null)); i++)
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
		// The page is ready when it has asked for nothing for a while. The stream of events never ends.
		let asked = Date.now();
		const open = new Set<Request>();
		page.on("request", (request) => {
			if (!request.url().endsWith("/api/events")) open.add(request);
		});
		const over = (request: Request) => {
			open.delete(request);
			asked = Date.now();
		};
		page.on("requestfinished", over);
		page.on("requestfailed", over);
		for (const path of paths) {
			await page.goto(`http://127.0.0.1:${port}/${path}`);
			for (let i = 0; i < 300 && (open.size || Date.now() - asked < 700); i++) await wait(100);
			await page.screenshot({ path: `${out}/${path.replaceAll("/", "-")}-${name}.png` });
		}
	}
	await browser.close();
} finally {
	server.kill();
}
