import AxeBuilder from "@axe-core/playwright";
import { test as base, expect } from "@playwright/test";

/** A signed-in page. The test fails if the page logged an error. */
export const test = base.extend<{ mayRefuse: boolean }>({
	/** For a test in which the hub turns something down on purpose: browsers log every such answer. */
	mayRefuse: [false, { option: true }],
	page: async ({ page, mayRefuse }, use) => {
		const problems: string[] = [];
		page.on("pageerror", (error) => problems.push(error.message));
		page.on("console", (message) => {
			const refused = /^Failed to load resource: .* status of (400|404|409|502)/.test(message.text());
			if (message.type() === "error" && !(mayRefuse && refused)) problems.push(message.text());
		});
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
	// Halfway through a fade, text is paler than anyone reads it. Loading lamps blink for ever, so those aren't waited for.
	// What was still loading can start to fade while this looks, so it looks again. A real problem is still there then.
	await expect(async () => {
		await page.evaluate(() =>
			Promise.allSettled(
				document
					.getAnimations()
					.filter((one) => one.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY)
					.map((one) => one.finished),
			),
		);
		const { violations } = await new AxeBuilder({ page }).analyze();
		expect(violations.map((one) => `${one.id}: ${one.nodes.map((node) => node.target).join(", ")}`)).toEqual(
			[],
		);
	}).toPass({ timeout: 8_000 });
}
