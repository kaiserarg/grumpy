import { expect, inspect, invite, type Person, test } from "./people";

/** Pages that anyone can open signed out, with their heading. */
const PUBLIC = {
	"/": /./,
	"/pricing": "Pricing",
	"/terms": "Terms of service",
	"/privacy": "Privacy",
	"/no-such-page": "Page not found",
	"/login": "Sign in",
	"/signup": "Create an account",
	"/contact": "Contact",
	"/deleted": "Your account is deleted",
};

test("signed-out pages", async ({ meet }) => {
	const { page } = await meet("Ann");
	for (const [path, heading] of Object.entries(PUBLIC)) {
		await page.goto(path);
		await inspect(page, heading);
	}
});

test("every settings page, as an owner", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	await inspectAll(ann, "Settings", `/w/${ann.workspaceId}/settings`);
});

test("every account page", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	await inspectAll(ann, "Account", "/account");
});

test("every settings page, as a member", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const bo = await meet("Bo", { invite: await invite(ann) });
	await inspectAll(bo, "Settings", `/w/${ann.workspaceId}/settings`);
});

/** Opens each page in a settings menu, so that a new page is tested without being listed here. */
async function inspectAll({ page }: Person, title: string, path: string) {
	await page.goto(path);
	const links = page.getByRole("navigation", { name: title, exact: true }).getByRole("link");
	await expect(links.first()).toBeVisible();
	for (const link of await links.all()) {
		await link.click();
		await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
		await inspect(page, title);
	}
}
