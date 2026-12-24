import { accessible, expect, menu, openMenu, test } from "./people";

test("opening a page moves focus to its heading and names the tab", async ({ meet }) => {
	const { page } = await meet("Ann", { workspace: "Ann Co" });
	await page.goto("/");
	const arrived = async (heading: string, title: RegExp) => {
		await expect(page.getByRole("heading", { name: heading, exact: true })).toBeFocused();
		await expect(page).toHaveTitle(title);
	};
	await menu(page, "Settings");
	await arrived("General", /^General/);
	await page.getByRole("link", { name: "Members" }).click();
	await arrived("Members", /^Members/);
	await page.goBack();
	await arrived("General", /^General/);
	await menu(page, "Account");
	await arrived("Profile", /^Profile/);
	await openMenu(page);
	await page.getByRole("button", { name: "Switch workspace" }).click();
	await page.getByRole("menuitem", { name: "New workspace" }).click();
	await arrived("Create a workspace", /^Create a workspace/);
	// Whoever starts typing right away keeps their place.
	await page.getByLabel("Workspace name").fill("Second");
	await page.keyboard.press("Enter");
	await arrived("Home", /^Home/);
});

test("Tab reaches the content first, past the menu", async ({ meet }) => {
	const { page } = await meet("Ann", { workspace: "Ann Co" });
	for (const path of ["/account", "/terms"]) {
		await page.goto(path);
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		await page.keyboard.press("Tab");
		await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
		await expect(page.getByRole("link", { name: "Skip to content" })).toBeInViewport();
		await page.keyboard.press("Enter");
		await expect(page.getByRole("main")).toBeFocused();
	}
});

test("questions open from the keyboard, are readable, and give focus back", async ({ meet }) => {
	const { page, workspaceId } = await meet("Ann", { workspace: "Ann Co" });
	const settings = `/w/${workspaceId}/settings`;
	for (const [path, button, role] of [
		[settings, "Delete workspace…", "alertdialog"],
		[`${settings}/members`, "Invite people", "dialog"],
		["/account", "Delete account…", "alertdialog"],
	] as const) {
		await page.goto(path);
		await page.getByRole("button", { name: button }).focus();
		await page.keyboard.press("Enter");
		const question = page.getByRole(role);
		await expect(question).toBeVisible();
		for (const scheme of ["light", "dark"] as const) await accessible(page, scheme);
		expect(await question.evaluate((box) => box.contains(document.activeElement))).toBe(true);
		await page.keyboard.press("Escape");
		await expect(question).toBeHidden();
		await expect(page.getByRole("button", { name: button })).toBeFocused();
	}
});
