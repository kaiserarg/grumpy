import { expect, inspect, linkFor, test } from "./people";

test("recover a forgotten password", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const elsewhere = await meet("Ann");
	const { page } = elsewhere;
	await page.goto("/login");
	await page.getByRole("link", { name: "Forgot your password?" }).click();
	// Both pages have an "Email" field, so wait until this one is there.
	await expect(page.getByRole("heading", { name: "Forgot your password?" })).toBeVisible();
	await page.getByLabel("Email").fill(ann.email);
	await page.getByRole("button", { name: "Get a link" }).click();
	await inspect(page, /your (email|link)/);

	await page.goto(await linkFor(ann.email, "Reset your password"));
	await inspect(page, "Choose a new password");
	await page.getByLabel("New password").fill("another horse entirely");
	await page.getByRole("button", { name: "Change password" }).click();
	await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
	await page.getByLabel("Email").fill(ann.email);
	await page.getByLabel("Password").fill("another horse entirely");
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();

	// Whoever was signed in with the old password isn't any more.
	await ann.page.goto(`/w/${ann.workspaceId}`);
	await expect(ann.page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("confirm an email address", async ({ meet }) => {
	const { page, email } = await meet("Ann", { workspace: "Ann Co" });
	await page.goto(await linkFor(email, "Confirm your email address"));
	await inspect(page, "Confirm your email");
	await page.getByRole("button", { name: "Confirm" }).click();
	await expect(page.getByText("Email address confirmed")).toBeVisible();
});
