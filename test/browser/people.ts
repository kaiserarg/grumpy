import { AxeBuilder } from "@axe-core/playwright";
import { type Browser, test as base, expect, type Locator, type Page } from "playwright/test";

export { expect };
export const PASSWORD = "correct horse battery";

/** Someone at their own browser. `problems` fills up with what a user should never cause. */
export type Person = { page: Page; name: string; email: string; workspaceId: string };
type Meet = (name: string, account?: { workspace: string } | { invite: string }) => Promise<Person>;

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
	const link = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: item });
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
	for (const scheme of ["light", "dark"] as const) await accessible(page, scheme);
}

export async function accessible(page: Page, scheme: "light" | "dark") {
	await page.emulateMedia({ colorScheme: scheme });
	await page.evaluate(async (dark) => {
		document.documentElement.classList.toggle("dark", dark);
		// Colors that are still fading would be measured halfway.
		await new Promise(requestAnimationFrame);
		await Promise.allSettled(document.getAnimations().map((animation) => animation.finished));
	}, scheme === "dark");
	const { violations } = await new AxeBuilder({ page }).analyze();
	const found = violations.flatMap(({ id, help, nodes }) =>
		nodes.map((node) => `${scheme}: ${id} (${help}) at ${node.target.join(" ")}\n${node.html}`),
	);
	expect.soft(found, `Accessibility of ${page.url()}`).toEqual([]);
}

export const row = (page: Page, name: string): Locator =>
	page.getByRole("row").filter({ has: page.getByText(name, { exact: true }) });
