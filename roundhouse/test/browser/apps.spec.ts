import { expect, sound, test } from "./base.ts";

test("an app gets a key, uses it, changes, and is removed", async ({ page, context, request }) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.goto("/settings/apps");
	const steps = page.getByRole("list", { name: "Steps" });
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
	await expect(steps).toContainText(`ANTHROPIC_AUTH_TOKEN=${key}`);

	await page.getByRole("button", { name: /Program/ }).click();
	await page.getByRole("option", { name: "Board and memory (MCP)" }).click();
	await expect(page.getByRole("listbox")).toHaveCount(0); // it fades, and a half faded color fails the check
	await expect(steps).toContainText(`/mcp --header "Authorization: Bearer ${key}"`);
	await sound(page);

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
	await page.getByText("The board and project memory", { exact: true }).click();
	await page.getByRole("button", { name: "Save" }).click();
	await expect(row).toContainText("This machine only");
	const listed = await request.post(new URL("/mcp", page.url()).href, {
		headers: { authorization: `Bearer ${key}`, accept: "application/json, text/event-stream" },
		data: { jsonrpc: "2.0", id: 1, method: "tools/list" },
	});
	expect(await listed.text()).toContain("add_task");

	await row.getByRole("button", { name: `Change ${name}` }).click();
	await page.getByRole("menuitem", { name: "Remove" }).click();
	await page.getByRole("button", { name: "Remove", exact: true }).click();
	await expect(row).toHaveCount(0);
	await page.reload();
	await expect(steps).toContainText("ANTHROPIC_AUTH_TOKEN=YOUR_KEY");
	expect(await page.content()).not.toContain(key);
});
