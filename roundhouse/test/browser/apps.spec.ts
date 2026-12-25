import { expect, sound, test } from "./base.ts";

test("an app gets a key, uses it, changes, and is removed", async ({ page, context, request }) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.goto("/settings/apps");
	await page.getByRole("button", { name: "Add app" }).click();
	const name = `Editor ${test.info().workerIndex}`;
	await page.getByLabel("Name").fill(name);
	await page.getByLabel("Limit in dollars").fill("nothing");
	await expect(page.getByRole("button", { name: "Make its key" })).toBeDisabled();
	await page.getByLabel("Limit in dollars").fill("2.50");
	await sound(page);
	await page.getByLabel("Limit in dollars").press("Enter");

	await expect(page.getByRole("heading", { name: `Key for ${name}` })).toBeVisible();
	await page.getByRole("button", { name: "Copy: the key" }).click();
	const key = await page.evaluate(() => navigator.clipboard.readText());
	expect(key).toMatch(/^rh-/);
	await sound(page);
	await page.getByRole("button", { name: "Done" }).click();
	await expect(page.locator(".apps-steps")).toContainText(`ANTHROPIC_AUTH_TOKEN=${key}`);

	const row = page.getByRole("row", { name });
	await expect(row).toContainText("Never");
	const answer = await request.post(new URL("/v1/chat/completions", page.url()).href, {
		headers: { authorization: `Bearer ${key}` },
		data: { model: "auto:local", messages: [{ role: "user", content: "hi" }] },
	});
	expect((await answer.json()).choices[0].message.content).toContain("heard: hi");
	await expect(row).toContainText("just now");

	await row.getByRole("button", { name: `Change ${name}` }).click();
	await page.getByRole("menuitem", { name: "Change" }).click();
	await page.getByText("Only models on this machine").click();
	await page.getByRole("button", { name: "Save" }).click();
	await expect(row).toContainText("This machine only");

	await row.getByRole("button", { name: `Change ${name}` }).click();
	await page.getByRole("menuitem", { name: "Remove" }).click();
	await page.getByRole("button", { name: "Remove", exact: true }).click();
	await expect(row).toHaveCount(0);
	await page.reload();
	await expect(page.locator(".apps-steps")).toContainText("YOUR_KEY");
	expect(await page.content()).not.toContain(key);
});
