/**
 * Real browsers play a whole match against a running server.
 *
 *   npx cf dev --mode fast      (in one terminal, timers run 5x faster)
 *   node scripts/play.mjs [url] [players] [full|quick] [screenshot folder] [apartment|subway] [bots]
 *
 * Needs Playwright with Chromium. It clicks what a person would click, and
 * fails on any page error or a phase that never ends.
 */
import { createRequire } from "node:module";

// Finds a global Playwright too, so the project doesn't have to carry it.
const { chromium } = createRequire(import.meta.url)("playwright");

const [url = "http://localhost:5173", count = "4", kind = "quick", shots, set = "apartment", bots] =
	process.argv.slice(2);
const n = Number(count);
const browser = await chromium.launch();
const problems = [];
const pages = [];

const made = await fetch(`${url}/api/rooms`, { method: "POST" });
const { code } = await made.json();
console.log(`Room ${code}`);

for (let i = 0; i < n; i++) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	page.on("pageerror", (e) => problems.push(`Player ${i + 1}: ${e.message}`));
	page.on("console", (m) => m.type() === "error" && problems.push(`Player ${i + 1}: ${m.text()}`));
	await page.goto(`${url}/${code}`);
	await page
		.getByLabel("Name")
		.fill(["Dana", "Sam", "Jo", "Priya", "Marcus", "Bea", "Otis", "Lin"][i]);
	await page.getByRole("button", { name: "Join room" }).click();
	await page
		.getByRole("heading", { name: `Room ${code}` })
		.first()
		.waitFor();
	pages.push(page);
}
await pages[0].getByLabel(set === "subway" ? /^Subway/ : /^NYC apartment/).click();
await pages[0].getByLabel(kind === "full" ? /^Full/ : /^Quick/).click();
if (bots) {
	await pages[0].getByLabel(bots === "0" ? "None" : new RegExp(`^${bots} bots?$`)).click();
}
await pages[0].getByRole("button", { name: "Start the match" }).click();

const random = (list) => list[Math.floor(Math.random() * list.length)];
const phaseOf = (page) =>
	page
		.locator(".stage")
		.getAttribute("data-phase", { timeout: 2000 })
		.catch(() => null);

/** One thing a person might do on this screen. */
async function play(page, phase, i, done) {
	const quick = { timeout: 1000 };
	const press = async (list) => {
		const buttons = await list.all();
		if (buttons.length) {
			await random(buttons).click(quick);
		}
	};
	const stage = page.locator(".stage");
	const once = (key) => !done.has(key) && done.add(key);
	if (phase === "game:shower:ready") {
		if (once("hold")) {
			await page.keyboard.down("Space");
		}
	} else if (phase === "game:shower:run") {
		if (once("release")) {
			await page.waitForTimeout(300 + Math.random() * 1500);
			await page.keyboard.up("Space");
			if (Math.random() < 0.2) {
				await page.keyboard.press("KeyF");
			}
		}
	} else if (phase === "game:shower:results") {
		if (once("up")) {
			showers.seen++;
			const mine = await stage.locator("li", { hasText: "You" }).first().textContent(quick);
			showers.out += Number(!/iced|never/.test(mine));
			await page.keyboard.up("Space");
		}
	} else if (/write|reply|building|label|:pack$|pitch$|explain|rename/i.test(phase)) {
		if (once("write")) {
			for (const box of await stage.locator("textarea").all()) {
				const line = `${random(["Soup", "Tuba", "Pigeon"])} again, number ${i + 1}${random("abcdefgh")}`;
				await box.fill(line, quick);
				await page.keyboard.press("Enter");
			}
		}
	} else if (/scale:(try|draw)/.test(phase)) {
		if (once("lines")) {
			const box = await stage.locator(".map-pad").boundingBox(quick);
			for (let line = 1; line <= 2; line++) {
				await stage.getByRole("button", { name: `Line ${line}`, exact: true }).click(quick);
				for (let k = 0; k < 4; k++) {
					await page.mouse.click(
						box.x + 30 + Math.random() * (box.width - 60),
						box.y + 30 + Math.random() * (box.height - 60),
					);
				}
			}
			await stage.getByRole("button", { name: "Undo" }).click(quick);
			if (phase.endsWith("draw")) {
				await stage.getByRole("button", { name: "Done" }).click(quick);
			}
		}
	} else if (/[tT]ip$/.test(phase)) {
		const add = stage.locator("button.add:enabled");
		if (await add.count()) {
			await press(add);
		}
	} else if (/:stand$|grandma/.test(phase)) {
		if (once("press")) {
			await press(stage.locator(".card button, .big button"));
		}
	} else if (/:follow$/.test(phase)) {
		if (once("press")) {
			await press(stage.locator("button.follow"));
			await press(stage.locator(".row button"));
		}
	} else if (/draw|ruin/.test(phase)) {
		if (once("draw")) {
			const box = await stage.locator("canvas").first().boundingBox(quick);
			for (let k = 0; k < 2; k++) {
				const at = () => [box.x + 60 + Math.random() * 300, box.y + 60 + Math.random() * 400];
				await page.mouse.move(...at());
				await page.mouse.down();
				await page.mouse.move(...at(), { steps: 6 });
				await page.mouse.up();
			}
			await stage.getByRole("button", { name: "Done" }).click(quick);
		}
	} else if (phase === "pickGames") {
		if (once("a")) {
			await stage
				.locator(".grid button")
				.nth(i % 3)
				.click(quick);
		}
		if (once("b")) {
			await stage
				.locator(".grid button")
				.nth((i + 1) % 3)
				.click(quick);
		}
	} else if (phase === "race:question") {
		if (once("answer")) {
			await press(stage.locator(".grid button:enabled"));
			await press(stage.locator(".big button"));
		}
	} else if (/intro|vote$|pick$|find|steal|trust|read$/.test(phase)) {
		if (once("press")) {
			await press(
				stage.locator(
					".card button:not(.quiet):enabled, .grid > button:enabled, .big button, button.main:enabled",
				),
			);
		}
	}
}

const showers = { seen: 0, out: 0 };
const seen = new Set();
const deadline = Date.now() + 20 * 60 * 1000;
await Promise.all(
	pages.map(async (page, i) => {
		let last = "";
		let done = new Set();
		for (;;) {
			const phase = await phaseOf(page);
			if (phase === "board") {
				break;
			}
			if (Date.now() > deadline) {
				throw new Error(`Stuck in ${phase}`);
			}
			const screen =
				phase &&
				`${phase}|${await page
					.locator(".stage h1")
					.first()
					.textContent({ timeout: 500 })
					.catch(() => "")}`;
			if (screen && screen !== last) {
				last = screen;
				done = new Set();
				if (i === 1 && !seen.has(phase)) {
					seen.add(phase);
					if (shots) {
						await page.screenshot({
							path: `${shots}/${String(seen.size).padStart(2, "0")}-${phase.replaceAll(":", "-")}.png`,
						});
					}
				}
				// Refresh now and then. The player should land back where they were.
				if (i === 2 && Math.random() < 0.08) {
					await page.reload();
				}
			}
			// A phase may end while someone is still clicking. That's normal.
			if (phase) {
				await play(page, phase, i, done).catch(() => {});
			}
			await page.waitForTimeout(60);
		}
	}),
);
if (shots) {
	await pages[1].screenshot({ path: `${shots}/99-board.png` });
}
console.log(`Finished after ${seen.size} kinds of phase: ${[...seen].join(", ")}`);
if (showers.seen > 0 && showers.out === 0) {
	problems.push("Nobody ever got out of the shower");
}
if (![...seen].some((phase) => phase.startsWith("race:"))) {
	problems.push("The match ended before the final race");
}
const real = problems.filter((p) => !p.includes("WebSocket is closed"));
for (const p of new Set(real)) {
	console.error(p);
}
await browser.close();
process.exit(real.length ? 1 : 0);
