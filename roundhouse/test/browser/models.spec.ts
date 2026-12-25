import { expect, sound, test } from "./base.ts";

test("point at a model, choose it with the keyboard, and turn it off and on again", async ({ page }) => {
	await page.goto("/models");
	const shown = page.getByRole("region", { name: "The model pointed at" });
	// The one used last, until another is chosen.
	await expect(shown.getByRole("heading")).toHaveText("Claude Opus 5.6");
	await expect(shown).toContainText("$4 in, $20 out per million tokens");
	await expect(shown).toContainText("You liked 6 of the 7 you rated");
	const sonnet = page.getByRole("button", { name: "Claude Sonnet 5.6" });
	await sonnet.hover();
	await expect(shown.getByRole("heading")).toHaveText("Claude Sonnet 5.6");
	await page.getByRole("heading", { name: "Models", level: 1 }).hover();
	await expect(shown.getByRole("heading")).toHaveText("Claude Opus 5.6");
	await sonnet.click();
	await page.keyboard.press("ArrowDown");
	await expect(shown.getByRole("heading")).not.toHaveText("Claude Sonnet 5.6");
	await page.keyboard.press("ArrowUp");
	await expect(sonnet).toBeFocused();
	await shown.getByRole("button", { name: "Turn off" }).click();
	await expect(sonnet).toHaveCount(0);

	await page.getByRole("link", { name: "Anthropic" }).click();
	await page
		.getByRole("row", { name: /Claude Sonnet 5.6/ })
		.getByText("Claude Sonnet 5.6")
		.click();
	await expect(page.getByRole("switch", { name: /Claude Sonnet 5.6/ })).toBeChecked();
});

test("find one model among many and correct its price", async ({ page }) => {
	await page.goto("/models/openrouter");
	await expect(page.getByRole("button", { name: /^Show more/ })).toBeVisible();
	await page.getByLabel("Search").fill("model 117");
	await expect(page.getByRole("row")).toHaveCount(2);
	await page.getByRole("button", { name: "Edit Model 117" }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Input", { exact: true }).fill("lots");
	await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
	await dialog.getByLabel("Input", { exact: true }).fill("0.25");
	await sound(page);
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole("row").nth(1)).toContainText("0.25");
	await page.getByRole("button", { name: "Edit Model 117" }).click();
	await dialog.getByRole("button", { name: "Undo my changes" }).click();
	await expect(page.getByRole("row").nth(1)).toContainText("1.17");
	await page.getByLabel("Search").fill("nothing like it");
	await expect(page.getByText('No model matches "nothing like it".')).toBeVisible();
});

test.describe("when the hub says no", () => {
	test.use({ mayRefuse: true });
	test("add an address, then remove it", async ({ page }) => {
		await page.goto("/models");
		await page.getByRole("button", { name: "Add an address" }).click();
		const dialog = page.getByRole("dialog");
		await dialog.getByLabel("Name").fill("Test box");
		await dialog.getByLabel("Address").fill("https://me:secret@example.com");
		await dialog.getByRole("button", { name: "Add address" }).click();
		await expect(dialog.getByRole("alert")).toContainText("A key has its own field.");
		await sound(page);
		await dialog.getByLabel("Address").fill("https://models.example/v1");
		await dialog.getByRole("button", { name: "Add address" }).click();
		const row = page.getByRole("row", { name: /Test box/ });
		await expect(row).toContainText("Working");
		await row.getByRole("button", { name: "More for Test box" }).click();
		await page.getByRole("menuitem", { name: "Remove from the list" }).click();
		await expect(row).toHaveCount(0);
	});
});

test("on a phone the drawing is stepped through", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/models");
	const shown = page.getByRole("region", { name: "The model pointed at" });
	const before = await shown.getByRole("heading").textContent();
	await shown.getByRole("button", { name: "Next model" }).click();
	await expect(shown.getByRole("heading")).not.toHaveText(before!);
	await page.goto("/models/openrouter");
	await expect(page.getByRole("heading", { name: "OpenRouter" })).toBeVisible();
	await sound(page);
	expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(0);
});
