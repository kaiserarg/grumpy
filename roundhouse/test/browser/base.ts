import AxeBuilder from "@axe-core/playwright";
import { test as base, expect } from "@playwright/test";

/** A signed-in page. The test fails if the page logged an error. */
export const test = base.extend({
	page: async ({ page }, use) => {
		const problems: string[] = [];
		page.on("pageerror", (error) => problems.push(error.message));
		page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
		await page.goto("/test-sign-in");
		await use(page);
		expect(problems, "errors in the browser's console").toEqual([]);
	},
});
export { expect };

/** Fits the screen, and has no accessibility problems that can be found by machine. */
export async function sound(page: import("@playwright/test").Page) {
	const wide = await page.evaluate(() => {
		const width = document.documentElement.clientWidth;
		return (
			document.documentElement.scrollWidth > width ||
			[...document.querySelectorAll("main")].some((main) => main.scrollWidth > main.clientWidth + 1)
		);
	});
	expect(wide, "scrolls sideways").toBe(false);
	const { violations } = await new AxeBuilder({ page }).analyze();
	expect(violations.map((one) => `${one.id}: ${one.nodes.map((node) => node.target).join(", ")}`)).toEqual(
		[],
	);
}
