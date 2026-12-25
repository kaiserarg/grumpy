import { readFile } from "node:fs/promises";
import type { Page } from "playwright/test";
import { expect, inspect, PASSWORD, test } from "./people";

async function signIn(page: Page, email: string, password: string) {
	await page.goto("/login");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(password);
	await page.getByRole("button", { name: "Sign in" }).click();
}

test("change the name and email address, and download your data", async ({ meet }) => {
	const { page, email } = await meet("Ann", { workspace: "Ann Co" });
	await page.goto("/account");
	await inspect(page, "Account");
	await page.getByLabel("Your name").fill("Anna");
	await page.getByRole("button", { name: "Save name" }).click();
	await expect(page.getByText("Name saved")).toBeVisible();

	const next = `new-${email}`;
	await page.getByLabel("New email").fill(next);
	await page.getByLabel("Password").fill("not my password");
	await page.getByRole("button", { name: "Change email" }).click();
	await expect(page.getByRole("alert")).toHaveText("Wrong password");
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Change email" }).click();
	await expect(page.getByText(`You sign in with ${next}`)).toBeVisible();

	const download = page.waitForEvent("download");
	await page.getByRole("button", { name: "Download" }).click();
	const file = JSON.parse(await readFile(await (await download).path(), "utf8"));
	expect(file.profile).toMatchObject([{ name: "Anna", email: next }]);
});

test("a new password signs out the other devices", async ({ meet }) => {
	const { page, email } = await meet("Ann", { workspace: "Ann Co" });
	const other = await meet("Other");
	await signIn(other.page, email, PASSWORD);
	await expect(other.page.getByRole("heading", { name: "Home" })).toBeVisible();

	await page.goto("/account/security");
	await expect(page.getByRole("button", { name: /^Sign out .+ on / })).toHaveCount(1);
	await inspect(page, "Account");
	await page.getByLabel("Current password").fill(PASSWORD);
	await page.getByLabel("New password").fill("a different password");
	await page.getByRole("button", { name: "Change password" }).click();
	await expect(page.getByText("Password changed")).toBeVisible();
	await expect(page.getByRole("button", { name: /^Sign out .+ on / })).toHaveCount(0);

	await other.page.reload();
	await expect(other.page.getByRole("heading", { name: "Sign in" })).toBeVisible();
	await signIn(other.page, email, "a different password");
	await expect(other.page.getByRole("heading", { name: "Home" })).toBeVisible();
});

test("delete the account", async ({ meet }) => {
	const { page, email } = await meet("Ann", { workspace: "Ann Co" });
	await page.goto("/account");
	await page.getByRole("button", { name: "Delete account…" }).click();
	const question = page.getByRole("alertdialog", { name: "Delete your account?" });
	await question.getByLabel("Password").fill(PASSWORD);
	await question.getByRole("button", { name: "Delete account" }).click();
	await expect(page.getByText("Your account is deleted")).toBeVisible();

	await signIn(page, email, PASSWORD);
	await expect(page.getByRole("alert")).toHaveText("Wrong email or password");
});
