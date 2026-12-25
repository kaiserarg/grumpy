import { expect, sound, test } from "./base.ts";

for (const colorScheme of ["light", "dark"] as const)
	for (const width of [1440, 390])
		for (const path of [
			"welcome",
			"settings/general",
			"settings/agents",
			"settings/notices",
			"settings/routing",
			"settings/apps",
			"settings/plans",
			"settings/data",
		])
			test(`${path}, ${width} wide, ${colorScheme}`, async ({ page }) => {
				await page.emulateMedia({ colorScheme });
				await page.setViewportSize({ width, height: 900 });
				await page.goto(`/${path}`);
				await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
				if (path !== "welcome") await expect(page.getByRole("link", { name: "Data" })).toBeInViewport();
				await sound(page);
			});

test("the theme holds after a reload, without a flash", async ({ page }) => {
	await page.goto("/settings");
	await expect(page).toHaveURL(/settings\/general/);
	await page.getByRole("radio", { name: "Dark" }).click();
	const ground = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
	expect(await ground()).toBe("oklch(0.16 0.004 260)");
	await page.reload({ waitUntil: "commit" });
	await page.waitForFunction(() => document.body);
	expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
	await page.getByRole("radio", { name: "Like the system" }).click();
	expect(await ground()).toBe("oklch(1 0 0)");
});

test("limits say what is wrong and are kept", async ({ page }) => {
	await page.goto("/settings/agents");
	await expect(page.getByRole("textbox", { name: "Tokens" })).toHaveValue("3,000,000");
	const steps = page.getByRole("textbox", { name: "Steps" });
	const save = page.getByRole("button", { name: "Save limits" });
	await expect(save).toBeDisabled();
	await steps.fill("1");
	await expect(page.getByText("From 5 to 2,000")).toBeVisible();
	await expect(save).toBeDisabled();
	await steps.fill("200");
	await page.getByRole("textbox", { name: "Dollars" }).fill("");
	await save.click();
	await expect(page.getByText("Limits saved.")).toBeVisible();
	await page.reload();
	await expect(steps).toHaveValue("200");
	await expect(page.getByRole("textbox", { name: "Dollars" })).toHaveValue("");
});

test("a backup is made, chosen for the next start, taken back and deleted", async ({ page }) => {
	await page.goto("/settings/data");
	await page.getByRole("button", { name: "Back up now" }).click();
	await page
		.getByRole("button", { name: /^Restore the backup/ })
		.first()
		.click();
	await page.getByRole("button", { name: "Restore at the next start" }).click();
	await expect(page.getByRole("status").filter({ hasText: "will be restored" })).toBeVisible();
	await page.getByRole("button", { name: "Don't restore" }).click();
	await expect(page.getByText("will be restored")).toBeHidden();
	await page
		.getByRole("button", { name: /^Delete the backup/ })
		.first()
		.click();
	await page.getByRole("button", { name: "Delete backup" }).click();
	await expect(page.getByRole("button", { name: /^Delete the backup/ })).toHaveCount(0);
	const download = page.waitForEvent("download");
	await page.getByRole("link", { name: "Export as JSON" }).click();
	expect((await download).suggestedFilename()).toMatch(/^roundhouse-.*\.json$/);
});

test("the first page finds a key, and goes on to Chat", async ({ page }) => {
	await page.goto("/welcome");
	await expect(page.getByRole("cell", { name: "Ollama" })).toBeVisible();
	await expect(page.getByText("OPENAI_API_KEY")).toBeVisible();
	await page.getByRole("button", { name: "Start chatting" }).click();
	await expect(page).toHaveURL(/\/chat/);
});

test("notices: an address is checked, kept without showing it, and can be removed", async ({ page }) => {
	await page.goto("/settings/notices");
	await page.getByRole("switch", { name: /limit is used up/ }).click({ force: true });
	const address = page.getByRole("textbox", { name: "Address" });
	const save = page.getByRole("button", { name: "Save address" });
	await expect(save).toBeDisabled();
	await address.fill("http://127.0.0.1:9/");
	await save.click();
	await expect(page.getByText("ends in a topic")).toBeVisible();
	await address.fill("http://127.0.0.1:9/a-long-topic");
	await save.click();
	await expect(page.getByText("ntfy, at 127.0.0.1:9")).toBeVisible();
	await page.getByRole("button", { name: "Send a notice" }).click();
	await expect(page.getByText(/didn't arrive, just now: 127.0.0.1:9 didn't answer/)).toBeVisible();
	await page.reload();
	await expect(page.getByRole("switch", { name: /limit is used up/ })).not.toBeChecked();
	await expect(page.getByText("a-long-topic")).toHaveCount(0);
	await page.getByRole("button", { name: "Remove the address" }).click();
	await expect(address).toBeVisible();
});

test("routing: a dry run says what and why, and a corrected kind holds", async ({ page }) => {
	await page.goto("/settings/routing");
	const ask = page.getByRole("textbox", { name: "What would you ask?" });
	await ask.fill("Tell me about our quarterly churn numbers");
	await page.getByRole("button", { name: "Show the pick" }).click();
	const kind = page.getByRole("button", { name: /Kind of work/ });
	await expect(kind).not.toHaveText(/Hard reasoning/);
	await expect(page.getByText(/^Read as/)).toBeVisible();
	await sound(page);
	await kind.click();
	await page.getByRole("option", { name: "Hard reasoning" }).click();
	await expect(page.getByText(/^You said that/)).toBeVisible();
	await expect(kind).toHaveText(/Hard reasoning/);
	const row = page.getByRole("row", { name: /tell me about our quarterly churn numbers/ });
	await expect(row).toContainText("Hard reasoning");
	await row.getByRole("button", { name: /^Remove/ }).click();
	await expect(row).toHaveCount(0);
});

test("routing: a project's mode and a model for a kind are kept", async ({ page }) => {
	await page.goto("/settings/routing");
	await page.getByRole("button", { name: /Mode of Atlas/ }).click();
	await page.getByRole("option", { name: /^Local only/ }).click();
	await expect(page.getByRole("button", { name: /Mode of Atlas/ })).toHaveText(/Local only/);
	await page.getByRole("button", { name: /Model for code/ }).click();
	await page.getByRole("option", { name: "Claude Haiku 5.5" }).click();
	const code = page.getByRole("row", { name: /^Code/ });
	await expect(code).toContainText("You chose it for code.");
	await page.reload();
	await expect(code).toContainText("You chose it for code.");
	await code.getByRole("button").click();
	await page.getByRole("option", { name: "The hub picks" }).click();
	await expect(code).not.toContainText("You chose it");
	await page.getByRole("button", { name: /Mode of Atlas/ }).click();
	await page.getByRole("option", { name: /^Same as the hub/ }).click();
	await expect(page.getByRole("button", { name: /Mode of Atlas/ })).toHaveText(/Same as the hub/);
});
