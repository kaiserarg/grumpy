import { readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { AxeBuilder } from "@axe-core/playwright";
import { type Browser, test as base, expect, type Locator, type Page } from "playwright/test";

export { expect };
export const PASSWORD = "correct horse battery";

/** Someone at their own browser. `problems` fills up with what a user should never cause. */
export type Person = { page: Page; name: string; email: string; workspaceId: string };
export type Meet = (
	name: string,
	account?: { workspace: string } | { invite: string },
) => Promise<Person>;

/**
 * `meet("Ann")` opens a browser for Ann, signed out. `meet("Ann", { workspace: "Ann Co" })` also
 * gives them an account, without clicking through the form. A test fails if anyone's page throws,
 * logs an error or gets a 5xx.
 */
export const test = base.extend<{ meet: Meet }>({
	meet: async ({ browser, contextOptions, viewport, isMobile, hasTouch, baseURL }, use, info) => {
		const problems: string[] = [];
		const people: Person[] = [];
		await use(async (name, account) => {
			const page = await open(browser, {
				...contextOptions,
				baseURL,
				viewport,
				isMobile,
				hasTouch,
				// The limits on signing in count by address, so everyone gets their own.
				extraHTTPHeaders: { "cf-connecting-ip": address() },
			});
			watch(page, name, problems);
			const email = `${name.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}@example.com`;
			const person = { page, name, email, workspaceId: "" };
			if (account) {
				const input = { name, email, password: PASSWORD, ...account };
				person.workspaceId = (await post(page, "/auth/signup", input)).workspaceId;
			}
			people.push(person);
			return person;
		});
		for (const { page, name } of people) {
			if (info.status !== info.expectedStatus) {
				await info.attach(name, { body: await page.screenshot(), contentType: "image/png" });
			}
			await page.context().close();
		}
		expect(problems).toEqual([]);
	},
});

/** Makes an invite to someone's workspace without clicking, and returns its token. */
export async function invite({ page, workspaceId }: Person, role: "admin" | "member" = "member") {
	const response = await post(page, `/workspaces/${workspaceId}/invites`, { role });
	return response.token as string;
}

/** Calls the API as the person whose page it is. */
export async function post(page: Page, path: string, data: object = {}) {
	const { baseURL } = test.info().project.use;
	const response = await page.request.post(`/api${path}`, {
		headers: { origin: baseURL as string },
		data,
	});
	expect(response.ok(), await response.text()).toBe(true);
	return response.json();
}

/** The newest message the app wants to send to this address. No provider is set up, so it waits. */
export function latestEmail(to: string) {
	const folder = `${process.env.E2E_STATE}/db/v3/d1/miniflare-D1DatabaseObject`;
	const file = readdirSync(folder).find((name) => /^[0-9a-f]+\.sqlite$/.test(name));
	const db = new DatabaseSync(`${folder}/${file}`, { readOnly: true });
	try {
		const select = "SELECT subject, text FROM outbox WHERE to_email = ? ORDER BY created_at DESC";
		return db.prepare(select).get(to) as { subject: string; text: string } | undefined;
	} finally {
		db.close();
	}
}

/** The link in a message, once it is there. */
export async function linkFor(to: string, subject: string) {
	await expect.poll(() => latestEmail(to)?.subject).toBe(subject);
	return latestEmail(to)?.text.match(/https?:\S+/)?.[0] as string;
}

const address = () => `10.${[1, 2, 3].map(() => Math.floor(Math.random() * 254) + 1).join(".")}`;

async function open(browser: Browser, options: Parameters<Browser["newContext"]>[0]) {
	const context = await browser.newContext(options);
	return context.newPage();
}

function watch(page: Page, name: string, problems: string[]) {
	page.on("pageerror", (error) => problems.push(`${name}: ${error.message}`));
	page.on("console", (message) => {
		// A refused request (4xx) is logged by the browser itself, and is often what a test is after.
		if (message.type() !== "error" || message.text().startsWith("Failed to load resource")) return;
		problems.push(`${name}: ${message.text()}`);
	});
	page.on("response", (response) => {
		if (response.status() >= 500) problems.push(`${name}: ${response.status()} ${response.url()}`);
	});
}

/** Follows a link in the app's side menu. */
export async function menu(page: Page, item: string) {
	const link = page.locator('[data-sidebar="sidebar"]').getByRole("link", { name: item });
	await openMenu(page);
	await link.click();
}

/** Opens the side menu, which a phone hides behind a button. */
export async function openMenu(page: Page) {
	const isPhone = (page.viewportSize()?.width ?? 0) < 768;
	if (isPhone) await page.getByRole("button", { name: "Toggle Sidebar" }).click();
}

/**
 * Checks that the page someone is looking at is finished: it has a heading and a title, fits the
 * screen's width, and passes the accessibility rules in light and dark.
 */
export async function inspect(page: Page, heading: string | RegExp) {
	await expect(page.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
	await expect(page.getByRole("status", { name: "Loading" })).toHaveCount(0);
	const { scrolls, wide } = await page.evaluate(() => {
		const width = document.documentElement.clientWidth;
		const wide = [...document.querySelectorAll("body *")]
			.filter((element) => element.getBoundingClientRect().right > width + 1)
			.map((element) => element.outerHTML.slice(0, 120));
		return { scrolls: document.documentElement.scrollWidth > width, wide };
	});
	expect(scrolls ? wide : [], "The page is wider than the screen").toEqual([]);
	await accessible(page);
}

/** Checks the accessibility rules in light and dark. Use it by itself for a dialog or menu that is open. */
export async function accessible(page: Page) {
	await rulesIn(page, "light");
	await rulesIn(page, "dark");
}

async function rulesIn(page: Page, scheme: "light" | "dark") {
	await page.emulateMedia({ colorScheme: scheme });
	await page.evaluate(
		(dark) => document.documentElement.classList.toggle("dark", dark),
		scheme === "dark",
	);
	await settle(page);
	let found = await violations(page, scheme);
	// A message that faded out during the check was measured halfway. What is really too faint still is
	// the second time, when nothing moves any more.
	if (found.some((text) => text.includes("color-contrast"))) {
		await settle(page);
		found = await violations(page, scheme);
	}
	expect.soft(found, `Accessibility of ${page.url()}`).toEqual([]);
}

/** Waits until colors and positions have stopped changing, but not for ever. */
async function settle(page: Page) {
	const stillMoving = await page.evaluate(async () => {
		const deadline = performance.now() + 5000;
		const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
		for (;;) {
			await pause(20);
			const moving = document.getAnimations().filter((animation) => {
				// Something that pulses for ever has no end to wait for.
				const end = animation.effect?.getComputedTiming().endTime;
				return animation.playState === "running" && end !== Number.POSITIVE_INFINITY;
			});
			if (!moving.length) return [];
			if (performance.now() > deadline) {
				return moving.map(({ effect, currentTime, startTime }) => {
					const { target } = effect as KeyframeEffect;
					return `${target?.outerHTML.slice(0, 200)} at ${currentTime} from ${startTime}`;
				});
			}
			// `finished` alone isn't enough: Chromium sometimes never settles it.
			await Promise.race([Promise.allSettled(moving.map((each) => each.finished)), pause(500)]);
		}
	});
	if (stillMoving.length) console.warn("Still moving after 5 seconds:", stillMoving);
}

async function violations(page: Page, scheme: "light" | "dark") {
	const axe = new AxeBuilder({ page });
	// Only colors differ in the dark.
	if (scheme === "dark") axe.withRules("color-contrast");
	const { violations } = await axe.analyze();
	return violations.flatMap(({ id, help, nodes }) =>
		nodes.map((node) => `${scheme}: ${id} (${help}) at ${node.target.join(" ")}\n${node.html}`),
	);
}

export const item = (page: Page, name: string): Locator =>
	page.getByRole("main").getByRole("listitem").filter({ hasText: name });
