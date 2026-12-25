import { accessible, expect, inspect, invite, item, type Meet, openMenu, test } from "./people";

/** Ann's workspace, with Bo in it. */
async function together(meet: Meet) {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const bo = await meet("Bo", { invite: await invite(ann) });
	return { ann, bo, members: `/w/${ann.workspaceId}/settings/members` };
}

test("the owner makes someone an admin, and then the owner", async ({ meet }) => {
	const { ann, bo, members } = await together(meet);
	await bo.page.goto(members);
	await expect(item(bo.page, "Ann")).toContainText("owner");
	await expect(bo.page.getByRole("button", { name: "Invite people" })).toHaveCount(0);

	await ann.page.goto(members);
	await ann.page.getByRole("button", { name: "Change Bo" }).click();
	await ann.page.getByRole("menuitem", { name: "Make admin" }).click();
	await expect(item(ann.page, "Bo")).toContainText("admin");
	await bo.page.reload();
	await expect(bo.page.getByRole("button", { name: "Invite people" })).toBeVisible();

	await ann.page.getByRole("button", { name: "Change Bo" }).click();
	await ann.page.getByRole("menuitem", { name: "Make owner" }).click();
	await ann.page.getByRole("button", { name: "Make owner" }).click();
	await expect(item(ann.page, "Bo")).toContainText("owner");
	await expect(item(ann.page, "Ann")).toContainText("admin");

	await ann.page.getByRole("link", { name: "Activity" }).click();
	await expect(ann.page.getByRole("heading", { name: "Activity", level: 2 })).toBeVisible();
	await inspect(ann.page, "Settings");
	await expect(ann.page.getByRole("listitem").filter({ hasText: /owner/ })).not.toHaveCount(0);
});

test("the owner removes someone, who can't get back in", async ({ meet }) => {
	const { ann, bo, members } = await together(meet);
	await ann.page.goto(members);
	await ann.page.getByRole("button", { name: "Change Bo" }).click();
	await ann.page.getByRole("menuitem", { name: "Remove" }).click();
	await accessible(ann.page);
	await ann.page.getByRole("button", { name: "Remove" }).click();
	await expect(ann.page.getByText("Bo was removed")).toBeVisible();
	await bo.page.goto(members);
	await expect(bo.page.getByText("Ann Co")).toHaveCount(0);
	await expect(bo.page.getByRole("heading", { level: 1 })).toBeVisible();
	await expect(bo.page.getByRole("heading", { name: "Settings" })).toHaveCount(0);
});

test("a member leaves, and the owner deletes the workspace", async ({ meet }) => {
	const { ann, bo } = await together(meet);
	const settings = `/w/${ann.workspaceId}/settings`;
	await bo.page.goto(settings);
	await bo.page.getByRole("button", { name: "Leave workspace" }).click();
	await bo.page.getByRole("button", { name: "Leave workspace" }).click();
	await expect(bo.page.getByText("You left Ann Co")).toBeVisible();
	// Bo has no workspace now, and can make one.
	await inspect(bo.page, "Create a workspace");
	await bo.page.getByLabel("Workspace name").fill("Bo Co");
	await bo.page.getByRole("button", { name: "Create workspace" }).click();
	await expect(bo.page.getByRole("heading", { name: "Home" })).toBeVisible();
	await openMenu(bo.page);
	await expect(bo.page.getByRole("button", { name: "Switch workspace" })).toContainText("Bo Co");

	await ann.page.goto(settings);
	await ann.page.getByRole("button", { name: "Delete workspace" }).click();
	const confirm = ann.page.getByRole("alertdialog");
	await confirm.getByRole("textbox").fill("Bo Co");
	await confirm.getByRole("button", { name: "Delete workspace" }).click();
	await expect(confirm.getByRole("alert")).toBeVisible();
	await confirm.getByRole("textbox").fill("Ann Co");
	await confirm.getByRole("button", { name: "Delete workspace" }).click();
	await expect(ann.page.getByText("Ann Co was deleted")).toBeVisible();
	await expect(ann.page.getByRole("heading", { name: "Create a workspace" })).toBeVisible();
});
