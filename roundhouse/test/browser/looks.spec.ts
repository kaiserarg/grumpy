// What a design review found and what should not come back: screens that are low, slow or full.
import { expect, sound, test } from "./base.ts";

test("on a low screen, what the agent does now is in view", async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 720 });
	await page.goto("/board/downloads/2");
	await expect(page.getByRole("region", { name: "Waits for you" })).toBeVisible();
	await expect(page.locator(".task-run .pane > :last-child")).toBeInViewport({ ratio: 1 });
	await expect(page.getByLabel("Write to Agent 1")).toBeInViewport({ ratio: 1 });
});

test("the board opens where someone is waited for", async ({ page }) => {
	await page.goto("/board");
	await expect(page.getByText(/tasks need you/)).toBeVisible();
});

test("a slow page says that it is reading", async ({ page }) => {
	let answer = () => {};
	const held = new Promise<void>((done) => {
		answer = done;
	});
	await page.route("**/api/board/**/diff", async (route) => {
		await held;
		await route.continue();
	});
	await page.goto("/board/downloads/3?view=changes");
	await expect(page.getByText("Reading the changes…")).toBeVisible();
	answer();
	await expect(page.getByText("5 files")).toBeVisible();
});

test.describe("on a phone", () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
	test("Escape closes the model menu, also with something typed", async ({ page }) => {
		await page.goto("/chat");
		const button = page.getByRole("button", { name: "Model: Auto" });
		for (const typed of ["", "opus"]) {
			await button.tap();
			const field = page.getByRole("searchbox", { name: "Search models" });
			await expect(field).toBeFocused();
			await page.keyboard.type(typed);
			await page.keyboard.press("Escape");
			await expect(field).toHaveCount(0);
			await expect(button).toBeFocused();
		}
		await sound(page);
	});
});
