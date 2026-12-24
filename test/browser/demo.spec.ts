import type { Page } from "playwright/test";
import { expect, inspect, test } from "./people";

const TITLE = "An agent fixes 37 orders, and you decide";

/** Starts it, and waits until the agent asks. Fails if the page calls the API for any of it. */
async function start(page: Page) {
	await page.goto("/demo");
	await expect(page.getByText("Simulated", { exact: true })).toBeVisible();
	await page.waitForLoadState("networkidle");
	const calls: string[] = [];
	page.on("request", (request) => {
		if (request.url().includes("/api/")) calls.push(request.url());
	});
	await page.getByRole("button", { name: "Start the demo" }).click();
	await expect(page.getByRole("heading", { name: "Change 37 rows" })).toBeVisible({
		timeout: 20_000,
	});
	return calls;
}

test("the demo waits for a press, changes 37 rows, and undoes it", async ({ meet }) => {
	const { page } = await meet("Ann");
	const calls = await start(page);
	const log = page.getByRole("log");
	await inspect(page, TITLE);
	// Nothing goes on without the visitor.
	await page.waitForTimeout(2500);
	await expect(log).not.toContainText("Approved by you");

	await page.getByRole("button", { name: "Approve" }).click();
	await expect(log).toContainText("saved a restore point, and changed them");
	await page.getByRole("button", { name: "Undo" }).click();
	await expect(page.getByRole("heading", { name: "Put back 37 rows" })).toBeVisible();
	await inspect(page, TITLE);
	await page.getByRole("button", { name: "Approve" }).click();
	await expect(log).toContainText("all of them have their old values again");
	await inspect(page, TITLE);
	expect(calls).toEqual([]);
});

test("denying in the demo changes nothing, and it can start again", async ({ meet }) => {
	const { page } = await meet("Ann");
	await start(page);
	await page.getByRole("button", { name: "Deny" }).click();
	await expect(page.getByRole("log")).toContainText("Nothing was changed");
	await page.getByRole("button", { name: "Start again" }).click();
	await expect(page.getByRole("log")).not.toContainText("Nothing was changed");
});
