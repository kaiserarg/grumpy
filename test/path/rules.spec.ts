import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "playwright/test";
import type { Policy, Rule } from "../../src/gate/policy";
import { connectAgent } from "./agent";
import { type Stage, startStage } from "./stage";

/** Rules made on the screen, and put in the server's file as the screen says, against a real database. */
test("a rule lets small changes run only once the server's own file does too", async ({ page }) => {
	const stage = await startStage({ say: console.log });
	try {
		await followRule(stage, page);
	} finally {
		await stage.stop();
	}
});

async function followRule(stage: Stage, page: Page) {
	const agent = await connectAgent(stage.url, stage.token);
	const change = async (where: object[], status: string) => {
		const { text } = await agent.call("database_update", {
			server: "web-1",
			database: "shop",
			table: { schema: "public", name: "orders" },
			where,
			set: { status },
		});
		return text;
	};
	const count = async (status: string) => {
		const [row] = await stage.shop<{ n: number }>(
			"SELECT count(*)::integer AS n FROM orders WHERE status = $1",
			[status],
		);
		return row?.n;
	};
	const upTo = (id: number) => [{ column: "id", is: "<=", value: id }];

	await page.goto(`${stage.url}/login`);
	await page.getByLabel("Email").fill(stage.email);
	await page.getByLabel("Password").fill(stage.password);
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page).toHaveURL(/\/w\//);

	const line = page.getByRole("list", { name: "Your rules" }).getByRole("listitem");
	const copied = await test.step("an admin adds the rule in the app", async () => {
		await page.goto(`${stage.url}/w/${stage.workspaceId}/rules`);
		await page.getByRole("button", { name: "Add rule" }).click();
		const form = page.getByRole("dialog");
		await form.getByLabel("About").selectOption("Databases");
		await form.getByLabel("Only in these tables (optional)").fill("shop/public.orders");
		await form.getByLabel("What happens").selectOption("Runs without asking");
		await form.getByLabel("Up to this many rows (optional)").fill("50");
		await form.getByRole("button", { name: "Add rule" }).click();
		await expect(line).toContainText("it still waits for approval there");
		await line.getByText("Allow it there too").click();
		return JSON.parse((await line.locator("code").textContent()) ?? "") as Rule;
	});

	await test.step("it still waits, because the server's file doesn't have it", async () => {
		expect(await change(upTo(37), "held")).toMatch(/waiting/i);
		expect(await count("held")).toBe(0);
	});

	await test.step("the owner adds it to the server's file, and 50 rows run", async () => {
		const file = join(stage.folder, "config", "policy.json");
		const policy: Policy = existsSync(file)
			? JSON.parse(readFileSync(file, "utf8"))
			: { version: 1, rules: [] };
		writeFileSync(file, JSON.stringify({ ...policy, rules: [...policy.rules, copied] }));
		await stage.airlock("policy", "check");
		expect(await change(upTo(50), "small")).toMatch(/done/i);
		expect(await count("small")).toBe(50);
	});

	await test.step("51 rows wait", async () => {
		expect(await change(upTo(51), "large")).toMatch(/waiting/i);
		expect(await count("large")).toBe(0);
	});

	await test.step("the page notices that the server allows it now", async () => {
		await expect(async () => {
			await page.reload();
			await expect(line).toBeVisible();
			await expect(line).not.toContainText("stricter", { timeout: 1000 });
		}).toPass({ timeout: 60_000 });
	});

	await test.step("without the rule in the app, the same change waits again", async () => {
		await line.getByRole("button", { name: /^Remove/ }).click();
		await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
		await expect(page.getByText("No rules yet")).toBeVisible();
		expect(await change(upTo(10), "again")).toMatch(/waiting/i);
		expect(await count("again")).toBe(0);
	});
	await agent.close();
}
