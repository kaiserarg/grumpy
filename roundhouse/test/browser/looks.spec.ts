// What a design review found and what should not come back: screens that are low, slow or full.
import { expect, sound, test } from "./base.ts";

test("on a low screen, what the agent does now is in view", async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 720 });
	await page.route("**/api/approvals", async (route) => {
		await page.locator(".task-run .pane > :last-child").waitFor();
		await route.continue();
	});
	await page.goto("/board/downloads/2");
	await expect(page.getByRole("region", { name: "Waits for you" })).toBeVisible();
	// Whatever comes first, the steps or the question above them. Rows end on fractions of a pixel.
	await expect(page.locator(".task-run .pane > :last-child")).toBeInViewport({ ratio: 0.9 });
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
	test("every section of Settings is in view", async ({ page }) => {
		await page.goto("/settings/data");
		const sections = page.getByRole("navigation", { name: "Settings" }).getByRole("link");
		await expect(sections.first()).toBeVisible();
		for (const one of await sections.all()) await expect(one).toBeInViewport({ ratio: 1 });
	});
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

/** Every name the hub sends, as long as one can be pasted. */
const long = `A name pasted from a document, ${"Donaudampfschifffahrt".repeat(4)}, and then some`;
const lengthen = (value: unknown, key = ""): unknown => {
	if (Array.isArray(value)) return value.map((one) => lengthen(one));
	if (value && typeof value === "object")
		return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, lengthen(one, key)]));
	return typeof value === "string" && value && ["title", "label", "name", "about"].includes(key)
		? long
		: value;
};
for (const width of [1440, 390]) {
	test(`long names stay on the page, ${width} wide`, async ({ page }) => {
		test.slow();
		await page.setViewportSize({ width, height: 900 });
		await page.route(/\/api\/(?!events)/, async (route) => {
			const response = await route.fetch();
			await route.fulfill({ response, json: lengthen(await response.json()) });
		});
		for (const path of [
			"chat/demo",
			"board/timetable",
			"board/downloads/3",
			"models",
			"usage",
			"settings/apps",
		]) {
			await page.goto(`/${path}`);
			await expect(
				page.locator("main").getByText("A name pasted").filter({ visible: true }).first(),
			).toBeVisible();
			await expect(page.locator("main [aria-busy=true]")).toHaveCount(0);
			await sound(page);
		}
	});
}
