import type { Page } from "playwright/test";
import { expect, inspect, invite, PASSWORD, test } from "./people";

const call = async (page: Page, method: string, path: string, data?: object) => {
	const origin = new URL(page.url()).origin;
	const answer = await page.request.fetch(`/api${path}`, { method, data, headers: { origin } });
	expect(answer.ok(), await answer.text()).toBe(true);
	return answer.json();
};
const item = (page: Page, name: string) =>
	page.getByRole("list", { name: "Members" }).getByRole("listitem").filter({ hasText: name });
/** Someone looks at another tab for a while, and comes back. */
const comeBack = async (page: Page) => {
	await page.clock.fastForward(60_000);
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
};

test("a changed role and a removal show up without reloading", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const bo = await meet("Bo", { invite: await invite(ann) });
	const members = `/w/${ann.workspaceId}/settings/members`;
	await ann.page.goto(members);
	await bo.page.clock.install();
	await bo.page.goto(members);
	await expect(item(bo.page, "Ann")).toBeVisible();
	await expect(bo.page.getByRole("button", { name: "Invite people" })).toHaveCount(0);

	const { user } = await call(bo.page, "GET", "/auth/me");
	const him = `/workspaces/${ann.workspaceId}/members/${user.id}`;
	await call(ann.page, "PATCH", him, { role: "admin" });
	await comeBack(bo.page);
	await expect(bo.page.getByRole("button", { name: "Invite people" })).toBeVisible();

	// Refused before coming back to the tab: the page catches up on that too.
	await call(ann.page, "PATCH", him, { role: "member" });
	await bo.page.getByRole("button", { name: "Invite people" }).click();
	await bo.page.getByRole("button", { name: "Create link" }).click();
	await expect(bo.page.getByRole("button", { name: "Create link" })).toHaveCount(0);
	await expect(item(bo.page, "Bo")).toContainText("member");

	await call(ann.page, "DELETE", him);
	await comeBack(bo.page);
	await inspect(bo.page, "You can't open this workspace");
	await expect(bo.page.getByText(bo.email)).toBeVisible();
	await bo.page.getByRole("link", { name: "Go to your workspaces" }).click();
	await expect(bo.page.getByRole("heading", { name: "Create a workspace" })).toBeVisible();
});

test("an invite opened with the wrong account can be used with another", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const cy = await meet("Cy", { workspace: "Cy Co" });
	const bo = await meet("Bo", { workspace: "Bo Co" });
	await bo.page.goto(`/join/${await invite(ann)}`);
	await inspect(bo.page, "Join Ann Co");
	await expect(bo.page.getByText(bo.email)).toBeVisible();
	await bo.page.getByRole("button", { name: "Use another account" }).click();
	await bo.page.getByRole("link", { name: "Sign in" }).click();
	await bo.page.getByLabel("Email").fill(cy.email);
	await bo.page.getByLabel("Password").fill(PASSWORD);
	await bo.page.getByRole("button", { name: "Sign in" }).click();
	await bo.page.getByRole("button", { name: "Join as Cy" }).click();
	await expect(bo.page).toHaveURL(new RegExp(`/w/${ann.workspaceId}$`));
});

test("a link to a page brings a signed-out person there after sign-in", async ({ meet }) => {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	const members = `/w/${ann.workspaceId}/settings/members`;
	await ann.page.context().clearCookies();
	await ann.page.goto(members);
	const signIn = async () => {
		await expect(ann.page.getByRole("heading", { name: "Sign in" })).toBeVisible();
		await ann.page.getByLabel("Email").fill(ann.email);
		await ann.page.getByLabel("Password").fill(PASSWORD);
		await ann.page.getByRole("button", { name: "Sign in" }).click();
		await expect(ann.page).toHaveURL(members);
		await expect(item(ann.page, "Ann")).toBeVisible();
	};
	await signIn();
	// The session ends while the page is open.
	await ann.page.context().clearCookies();
	await ann.page.getByRole("button", { name: "Invite people" }).click();
	await ann.page.getByRole("button", { name: "Create link" }).click();
	await signIn();
});
