import type { Page } from "@playwright/test";
import { expect as soon, sound, test } from "./base.ts";
import { many } from "./many.ts";

// Each answer here runs git a few times. On a busy machine that takes seconds.
const expect = soon.configure({ timeout: 20_000 });

test.describe.configure({ timeout: 90_000 });
const picture = (page: Page) => page.locator("[data-slot=picture]");
const pieces = (page: Page) => page.locator("[data-slot=piece]");
const where = (page: Page) => page.locator("[data-slot=where]");
const legend = (page: Page, state: string) => page.locator(`[data-slot=legend] [data-state=${state}]`);

test.beforeEach(async ({ page }) => {
	await page.goto("/memory/timetable");
	await expect(pieces(page)).toHaveCount(18);
	await expect(legend(page, "holds")).not.toHaveText(/^0 /);
});

for (const width of [1440, 390]) {
	for (const colorScheme of ["light", "dark"] as const) {
		test(`the picture and a piece, ${width} wide, ${colorScheme}`, async ({ page }) => {
			await page.emulateMedia({ colorScheme });
			await page.setViewportSize({ width, height: 900 });
			await sound(page);
			await page.getByRole("button", { name: /A seat is held for 10 minutes/ }).click();
			await expect(page.getByText("+ export const holdMinutes = 15;")).toBeVisible();
			await sound(page);
		});
	}
}

test("going back along the commits brings back what was known", async ({ page }) => {
	const undone = legend(page, "undone");
	await expect(undone).toContainText("2");
	const places = () => pieces(page).evaluateAll((all) => all.map((one) => one.getAttribute("style")));
	const before = await places();
	const slider = page.getByRole("slider", { name: "Commit" });
	await slider.focus();
	// Faster than the address can follow.
	for (let i = 0; i < 4; i++) await slider.press("ArrowLeft");
	await expect(where(page)).toContainText("Move to port 9000");
	await expect(slider).toHaveAttribute("aria-valuetext", /Move to port 9000/);
	await expect(undone).toHaveCount(0);
	await expect(where(page)).toContainText("2 learned", { timeout: 30_000 });
	expect(await places()).toEqual(before);
	const changes = page.getByRole("list", { name: "What this commit changed" });
	await expect(changes.getByRole("listitem").first()).toContainText("Learned");
	await expect(page.locator("[data-slot=piece][data-changed]")).toHaveCount(3);
	await page.reload();
	await expect(where(page)).toContainText("Move to port 9000");
});

test("the picture by keyboard: along what rests on what, and to its reasons", async ({ page }) => {
	const piece = (name: RegExp) => picture(page).getByRole("button", { name });
	const held = piece(/^To check: A seat is held/);
	const payment = piece(/^Shaken: The payment page/);
	await held.focus();
	await page.keyboard.press("ArrowRight");
	await expect(payment).toBeFocused();
	await expect(page.locator("[data-slot=note]")).toContainText("It rests on");
	await page.keyboard.press("Enter");
	const details = page.getByRole("complementary", { name: "The chosen piece" });
	await expect(details.getByRole("link", { name: /^A seat is held/ })).toBeVisible();
	await expect(payment).toHaveAttribute("aria-pressed", "true");
	await page.keyboard.press("ArrowLeft");
	await expect(held).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(details).toHaveCount(0);
	// One stop for the Tab key, however many pieces there are.
	await expect(page.locator('[data-slot=piece][tabindex="0"]')).toHaveCount(1);
});

test("a chosen piece is not under what is told about it, on a phone", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	const last = picture(page).getByRole("button", { name: /Bookings are kept for 30 days/ });
	await last.click();
	const details = page.getByRole("complementary", { name: "The chosen piece" });
	await expect(details).toBeVisible();
	await expect
		.poll(async () => {
			const [a, b] = [await last.boundingBox(), await details.boundingBox()];
			return a!.y > 0 && a!.y + a!.height <= b!.y;
		})
		.toBe(true);
});

test("500 pieces: lamps first, a folder in words, no sideways scrolling", async ({ page }) => {
	await many(page, 500);
	for (const width of [1440, 390]) {
		await page.setViewportSize({ width, height: 900 });
		await page.goto("/memory/timetable");
		await expect(pieces(page)).toHaveCount(500);
		await expect(picture(page).getByText(/^Piece \d+ says/)).toHaveCount(0);
		await sound(page);
		await page.locator('[data-id="p4"]').focus();
		await page.keyboard.press("ArrowLeft");
		await expect(page.locator("[data-slot=note]")).toContainText("Piece 3 says");
		await page.getByRole("button", { name: "src/billing", exact: true }).click();
		await expect(
			picture(page)
				.getByText(/^Piece \d+ says/)
				.first(),
		).toBeVisible();
		expect(await pieces(page).count()).toBeLessThan(100);
		await sound(page);
		await page.getByRole("button", { name: "Show the whole project" }).click();
		await expect(pieces(page)).toHaveCount(500);
	}
});

test("search and state narrow the list", async ({ page }) => {
	await page.getByRole("textbox", { name: "Search" }).fill("listens on port");
	// In the picture nothing moves: what was found stands out.
	await expect(page.getByText("2 found")).toBeVisible();
	await expect(page.locator("[data-slot=piece][data-near]")).toHaveCount(2);
	await expect(pieces(page)).toHaveCount(18);
	await page.getByRole("radio", { name: "List" }).click();
	await expect(page.locator("tbody tr")).toHaveCount(1);
	await page.getByRole("button", { name: /State/ }).click();
	await page.getByRole("option", { name: /^Everything/ }).click();
	await expect(page.locator("tbody tr")).toHaveCount(2);
});

test("a person adds, confirms, and takes back", async ({ page }) => {
	await page.getByRole("button", { name: "Add a piece" }).click();
	await page.getByLabel("What is true?").fill("Prices never include the harbour tax.");
	await page.getByLabel("What in the code is it about?").fill("src/price/price.ts#price");
	await page.getByRole("button", { name: "Add", exact: true }).click();
	const details = page.getByRole("complementary", { name: "The chosen piece" });
	await expect(details.getByRole("heading", { level: 2 })).toHaveText(
		"Prices never include the harbour tax.",
	);
	await expect(details.getByText("The same as then")).toBeVisible();

	await page.getByRole("button", { name: /A seat is held for 10 minutes/ }).click();
	await details.getByRole("button", { name: "Still true" }).click();
	await expect(details.getByText("Confirmed by you")).toBeVisible();
	await expect(legend(page, "check")).toHaveText("0 to check");

	await page.getByRole("button", { name: /The database uses write-ahead/ }).click();
	await details.getByRole("button", { name: "More" }).click();
	await page.getByRole("menuitem", { name: /^Take it back/ }).click();
	const dialog = page.getByRole("dialog");
	await expect(dialog.getByText("Search may read the database")).toBeVisible();
	await dialog.getByLabel("Why?").fill("We went back to the old journal.");
	await dialog.getByRole("button", { name: "Take back" }).click();
	await expect(legend(page, "shaken")).toHaveText("2 shaken");
});

test("a project whose folder is gone says so", async ({ page }) => {
	await page.getByRole("button", { name: /Project/ }).click();
	await page.getByRole("option", { name: /^website/ }).click();
	await expect(page.getByText("isn't at /home/ada/code/website any more")).toBeVisible();
	await sound(page);
	// Without a name in the address, it opens on one that something is known about.
	await page.goto("/memory");
	await expect(pieces(page)).toHaveCount(18);
});
