import { expect as soon, sound, test } from "./base.ts";

// Each answer here runs git a few times. On a busy machine that takes seconds.
const expect = soon.configure({ timeout: 20_000 });
test.describe.configure({ timeout: 90_000 });

for (const width of [1440, 390]) {
	for (const colorScheme of ["light", "dark"] as const) {
		test(`views, and one with a fact beside it, ${width} wide, ${colorScheme}`, async ({ page }) => {
			await page.emulateMedia({ colorScheme });
			await page.setViewportSize({ width, height: 900 });
			await page.goto("/memory/timetable/views");
			await expect(page.getByText("2 facts have changed")).toBeVisible();
			await sound(page);
			await page.getByRole("link", { name: /How a booking works/ }).click();
			await expect(page.getByText("2 facts under this page have changed.")).toBeVisible();
			await page.getByRole("link", { name: "The booking service listens on port 9000." }).click();
			const beside = page.getByRole("complementary", { name: "The chosen piece" });
			await expect(beside.getByRole("heading", { level: 2 })).toContainText("port 9000");
			await sound(page);
		});
	}
}

test("a person asks, reads, saves, finds it again and deletes it", async ({ page }) => {
	await page.goto("/memory/timetable");
	await page.getByRole("radio", { name: "Views" }).click();
	await page
		.getByRole("textbox", { name: /Ask what is known/ })
		.fill("What does a seat cost, and which port does the service listen on?");
	await page.keyboard.press("Enter");
	await expect(page.getByRole("heading", { name: "Prices and seats" })).toBeVisible();
	const written = page.locator("[data-slot=written]");
	// What a model writes can't put a picture or a link on the page.
	await expect(written).toContainText("<img src=x onerror=alert(1)> [click](https://example.com)");
	await expect(written.locator("img")).toHaveCount(0);
	await expect(written.locator('a[href^="http"]')).toHaveCount(0);
	await expect(written.getByText("No source")).toHaveCount(1);
	await sound(page);
	await page.getByRole("button", { name: "Save" }).click();
	await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
	await page.getByRole("link", { name: "All views" }).click();
	await page
		.getByRole("list", { name: "Saved" })
		.getByRole("link", { name: /Prices and seats/ })
		.click();
	await page.getByRole("button", { name: "More" }).click();
	await page.getByRole("menuitem", { name: /^Delete/ }).click();
	await expect(page.getByRole("list", { name: "Saved" }).getByRole("listitem")).toHaveCount(1);
});

test("a fact is corrected beside the page, and the page says so and catches up", async ({ page }) => {
	await page.goto("/memory/timetable/views/booking");
	await page
		.getByRole("link", { name: /^Fact 1, changed/ })
		.first()
		.click();
	const beside = page.getByRole("complementary", { name: "The chosen piece" });
	await beside.getByRole("button", { name: "Still true" }).click();
	await expect(page.getByText("A fact under this page has changed.")).toBeVisible();
	await page.getByRole("button", { name: "Bring it up to date" }).click();
	await expect(page.getByRole("heading", { name: "Prices and seats" })).toBeVisible();
	await expect(page.getByRole("button", { name: "Write it again" })).toBeVisible();
	await expect(page.getByText(/under this page/)).toHaveCount(0);
});
