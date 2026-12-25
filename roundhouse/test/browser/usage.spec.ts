import { readFileSync } from "node:fs";
import { expect, sound, test } from "./base.ts";

test("a limit can be added, says what it will do, and comes back after it was removed", async ({ page }) => {
	await page.goto("/usage");
	await page.getByRole("button", { name: "Add a limit" }).click();
	await page.getByRole("menuitem", { name: /^Monthly budget/ }).click();
	const dialog = page.locator("[data-slot=dialog]");
	const add = dialog.getByRole("button", { name: "Add limit" });
	await expect(add).toBeDisabled();
	await dialog.getByLabel(/^Amount/).fill("1,250");
	await dialog.getByLabel("Name").fill("Test budget");
	await expect(dialog).toContainText(
		"When you have used $1,250 in a month, requests stop, except to models that cost nothing. It starts again on the 1st.",
	);
	await sound(page);
	await dialog.getByLabel(/^Amount/).press("Enter");
	const row = page.getByRole("row", { name: /Test budget/ });
	await expect(row).toContainText("of $1,250");
	await row.getByRole("button", { name: "Change Test budget" }).click();
	await page.getByRole("menuitem", { name: "Remove" }).click();
	await expect(row).toHaveCount(0);
	await page.getByRole("button", { name: "Undo" }).click();
	await expect(row).toHaveCount(1);
	await row.getByRole("button", { name: "Change Test budget" }).click();
	await page.getByRole("menuitem", { name: "Remove" }).click();
	await expect(row).toHaveCount(0);
});

test("the mode is set in the sidebar, and on the page itself on a phone", async ({ page }) => {
	await page.goto("/settings");
	await page.getByRole("button", { name: /Mode/ }).click();
	await page.getByRole("option", { name: /^Best/ }).click();
	await expect(page.getByRole("complementary", { name: "Sidebar" })).toContainText(
		"The best model first, whatever it costs.",
	);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/usage");
	const main = page.getByRole("main");
	await main.locator("[data-slot=mode]").getByRole("button").click();
	await page.getByRole("option", { name: /^Auto/ }).click();
	await expect(main).toContainText("Saving: “Claude, week”");
});

test("the chart is read by keyboard, and has the same numbers as a table", async ({ page }) => {
	await page.goto("/usage");
	const chart = page.getByRole("img", { name: /^Use over time/ });
	await chart.focus();
	await chart.press("ArrowLeft");
	await expect(page.locator("[data-slot=readout]")).toBeVisible();
	await chart.press("Escape");
	await expect(page.locator("[data-slot=readout]")).toHaveCount(0);
	await page.getByRole("radio", { name: "Week" }).click();
	await page.getByRole("button", { name: "Show table" }).click();
	await expect(page.locator("[data-slot=usage-chart] tbody tr")).toHaveCount(7);
	await sound(page);
});

test("what it was spent on follows the split and the range, and both stay in the address", async ({
	page,
}) => {
	await page.goto("/usage");
	await expect(page.getByRole("heading", { name: /^\$[\d.,]+ paid in the last 30 days$/ })).toBeVisible();
	await expect(page.getByText(/(more|less) than in the 30 days before, when it was \$/)).toBeVisible();
	await page.getByRole("button", { name: /Split/ }).click();
	await page.getByRole("option", { name: "By kind of work" }).click();
	const spent = page.locator("[data-slot=usage-spent]");
	await expect(spent.getByRole("row", { name: /^Writing/ })).toBeVisible();
	await page.getByRole("radio", { name: "Week" }).click();
	await expect(page.getByRole("heading", { name: /in the last 7 days$/ })).toBeVisible();
	await page.reload();
	await expect(page.getByRole("radio", { name: "Week" })).toBeChecked();
	await expect(spent.getByRole("row", { name: /^Writing/ })).toBeVisible();
	await sound(page);
});

for (const width of [1440, 390]) {
	test(`a request opens to how it was routed, ${width} wide`, async ({ page }) => {
		await page.setViewportSize({ width, height: 900 });
		await page.goto("/usage");
		const ledger = page.locator("[data-slot=usage-ledger]");
		await ledger.getByRole("button", { name: "Claude Haiku 5.5" }).first().click();
		await expect(ledger).toContainText("Best at code for you");
		await expect(ledger).toContainText("It reads 40,000 tokens at most, and this needs 61,000.");
		await sound(page);
	});
}

test("the ledger is filtered, paged and exported", async ({ page }) => {
	await page.goto("/usage");
	const rows = page.locator("[data-slot=request]");
	await expect(rows).toHaveCount(50);
	await page.getByRole("button", { name: "Show earlier ones" }).click();
	await expect(rows).toHaveCount(100);
	await page.getByRole("button", { name: /Result/ }).click();
	await page.getByRole("option", { name: "Failed" }).click();
	await expect(rows.first()).toContainText("Failed");
	await expect(rows.filter({ hasText: "Answered" })).toHaveCount(0);
	const download = page.waitForEvent("download");
	await page.getByRole("link", { name: "Export as CSV" }).click();
	const lines = readFileSync(await (await download).path(), "utf8")
		.trim()
		.split("\r\n");
	expect(lines.length).toBeGreaterThan(1);
	expect(lines.slice(1).every((line) => line.includes(",error,"))).toBe(true);
});
