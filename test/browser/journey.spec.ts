import { expect, inspect, menu, openMenu, PASSWORD, row, test } from "./people";

test("sign up, invite a colleague, and work together", async ({ meet }) => {
	const ann = await meet("Ann");
	await ann.page.goto("/signup");
	await inspect(ann.page, "Create an account");
	await ann.page.getByLabel("Your name").fill("Ann");
	await ann.page.getByLabel("Workspace name").fill("Ann Co");
	await ann.page.getByLabel("Email").fill(ann.email);
	await ann.page.getByLabel(/Password/).fill(PASSWORD);
	await ann.page.getByRole("button", { name: "Create account" }).click();
	await inspect(ann.page, "Home");

	await menu(ann.page, "Members");
	await ann.page.getByRole("button", { name: "Create invite link" }).click();
	const link = await ann.page.getByRole("textbox", { name: "Invite link" }).inputValue();
	await ann.page.keyboard.press("Escape");

	const bo = await meet("Bo");
	await bo.page.goto(link);
	await inspect(bo.page, "Join Ann Co");
	await bo.page.getByLabel("Your name").fill("Bo");
	await bo.page.getByLabel("Email").fill(bo.email);
	await bo.page.getByLabel(/Password/).fill(PASSWORD);
	await bo.page.getByRole("button", { name: "Create account" }).click();
	await expect(bo.page.getByRole("heading", { name: "Home" })).toBeVisible();
	await openMenu(bo.page);
	await expect(bo.page.getByRole("button", { name: "Switch workspace" })).toHaveText("Ann Co");

	await ann.page.reload();
	await expect(row(ann.page, "Bo")).toContainText("member");
	await inspect(ann.page, "Members");
});

test("someone with an account joins with an invite link", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const bo = await meet("Bo", { workspace: "Bo Co" });
	const invite = await ann.page.request.post(`/api/workspaces/${ann.workspaceId}/invites`, {
		headers: { origin: new URL(test.info().project.use.baseURL as string).origin },
		data: { role: "member" },
	});
	const { token } = await invite.json();
	await bo.page.goto(`/join/${token}`);
	await inspect(bo.page, "Join Ann Co");
	await bo.page.getByRole("button", { name: "Join as Bo" }).click();
	await expect(bo.page.getByRole("heading", { name: "Home" })).toBeVisible();
	await openMenu(bo.page);
	await bo.page.getByRole("button", { name: "Switch workspace" }).click();
	await bo.page.getByRole("menuitem", { name: "Bo Co" }).click();
	await expect(bo.page).toHaveURL(new RegExp(bo.workspaceId));
});

test("rename the workspace, sign out and sign back in", async ({ meet }) => {
	const { page, email } = await meet("Ann", { workspace: "Ann Co" });
	await page.goto("/");
	await menu(page, "Settings");
	await inspect(page, "Settings");
	await page.getByLabel("Workspace name").fill("Ann & Co");
	await page.getByRole("button", { name: "Save" }).click();
	await expect(page.getByText("Saved")).toBeVisible();
	await openMenu(page);
	await expect(page.getByRole("button", { name: "Switch workspace" })).toHaveText("Ann & Co");
	await page.getByRole("button", { name: "Sign out" }).click();
	await inspect(page, "Sign in");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill("not my password");
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page.getByRole("alert")).toHaveText("Wrong email or password");
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
});

test("a dead invite link says so", async ({ meet }) => {
	const { page } = await meet("Bo");
	await page.goto("/join/nonsense");
	await inspect(page, /invite/);
});
