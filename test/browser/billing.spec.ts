import { expect, inspect, test } from "./people";

test("pay for a plan, fail a payment, and cancel", async ({ meet }) => {
	const { page } = await meet("Ann", { workspace: "Ann Co" });
	await page.goto("/pricing");
	await page.getByRole("link", { name: "Choose Pro" }).click();
	await inspect(page, "Settings");
	await page.getByRole("button", { name: "Switch to Pro" }).click();
	await page.getByRole("button", { name: "Pay" }).click();
	await expect(page.getByText("You're on the Pro plan")).toBeVisible();
	await expect(page.getByRole("heading", { name: "Pro plan" })).toBeVisible();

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
	await page.getByRole("link", { name: "Choose Team" }).click();
	await page.getByLabel("Your name").fill("Ann");
	await page.getByLabel("Workspace name").fill("Ann Co");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel(/Password/).fill("correct horse battery");
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page.getByRole("button", { name: "Switch to Team" })).toBeVisible();
});
