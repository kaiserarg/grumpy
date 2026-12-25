import { expect, sound, test } from "./base.ts";

test("logs are read only after a yes, and can be forgotten", async ({ page }) => {
	await page.request.get("/test-no-logs");
	await page.goto("/settings/plans");
	const row = page.getByRole("row", { name: /^Claude Code .*(logs|requests|read)/i });
	await expect(row).toContainText("Not read");
	await expect(page.getByText("Not kept", { exact: true })).toBeVisible();
	await sound(page);

	await page.getByRole("button", { name: "Count it" }).click();
	await expect(row).toContainText("3 requests, read just now");
	await expect(page.getByRole("button", { name: "Count it" })).toHaveCount(0);
	await sound(page);

	await row.getByRole("button", { name: /Forget/ }).click();
	await page.getByRole("dialog").getByRole("button", { name: "Forget" }).click();
	await expect(row).toContainText("Not read");
	await expect(row.getByRole("switch")).not.toBeChecked();
	await page.reload();
	await expect(row).toContainText("Not read");
	await expect(page.getByRole("button", { name: "Count it" })).toHaveCount(0);
});
