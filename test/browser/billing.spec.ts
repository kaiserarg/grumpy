import { expect, inspect, test } from "./people";

test("pay for a plan, fail a payment, and cancel", async ({ meet }) => {
	const { page } = await meet("Ann", { workspace: "Ann Co" });
	await page.goto("/pricing");
	await page.getByRole("link", { name: "Choose Solo" }).click();
	await inspect(page, "Settings");
	await page.getByRole("button", { name: "Switch to Solo" }).click();
	await page.getByRole("button", { name: "Pay" }).click();
	await expect(page.getByText("You're on the Solo plan")).toBeVisible();
	await expect(page.getByRole("heading", { name: "Solo plan" })).toBeVisible();

	await page.getByRole("button", { name: "Manage billing" }).click();
	await page.getByRole("button", { name: "Make a payment fail" }).click();
	await expect(page.getByText("We couldn't collect your last payment")).toBeVisible();
	await inspect(page, "Settings");
	await page.getByRole("button", { name: "Update payment details" }).click();
	await page.getByRole("button", { name: "Update card" }).click();
	await expect(page.getByText(/Renews on/)).toBeVisible();

	await page.getByRole("button", { name: "Manage billing" }).click();
	await page.getByRole("button", { name: "Cancel now" }).click();
	await expect(page.getByRole("heading", { name: "Free plan" })).toBeVisible();
});

test("a stranger picks a plan before having an account", async ({ meet }) => {
	const { page, email } = await meet("Ann");
	await page.goto("/pricing");
	await page.getByRole("link", { name: "Choose Agency" }).click();
	await page.getByLabel("Your name").fill("Ann");
	await page.getByLabel("Workspace name").fill("Ann Co");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel(/Password/).fill("correct horse battery");
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page.getByRole("button", { name: "Switch to Agency" })).toBeVisible();
});

test("without Stripe's keys, the billing page says so and sells nothing", async ({ meet }) => {
	const { page, workspaceId } = await meet("Ann", { workspace: "Ann Co" });
	// The served app has the fake Stripe's keys, so this is the answer it gives without them.
	await page.route("**/api/workspaces/*/billing", async (route) => {
		const response = await route.fetch();
		await route.fulfill({ response, json: { ...(await response.json()), configured: false } });
	});
	await page.goto(`/w/${workspaceId}/settings/billing`);
	await expect(page.getByText("Billing isn't set up yet")).toBeVisible();
	await expect(page.getByRole("button", { name: /Switch to|Manage billing/ })).toHaveCount(0);
	await inspect(page, "Settings");
});
