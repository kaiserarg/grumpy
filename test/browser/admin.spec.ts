import { expect, inspect, item, linkFor, menu, PASSWORD, post, test } from "./people";

test("the business owner gets in, and suspends and restores someone", async ({ meet }, info) => {
	// Every admin page, each checked in light and dark.
	test.slow();
	const customer = await meet("Cleo", { workspace: `Cleo ${info.project.name}` });
	const { page } = await meet("Boss");
	// One of ADMIN_EMAILS, for each screen size.
	const email = `boss-${info.project.name}@example.com`;
	await post(page, "/auth/signup", { name: "Boss", email, password: PASSWORD });

	// Typing the address isn't enough.
	await page.goto("/admin");
	await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();

	// The way in that the README describes, while no email can be sent.
	await page.context().clearCookies();
	await page.goto("/forgot");
	await page.getByLabel("Email").fill(email);
	await page.keyboard.press("Enter");
	await page.goto(await linkFor(email, "Reset your password"));
	const password = "a much newer password";
	await page
		.getByLabel(/password/i)
		.first()
		.fill(password);
	await page.keyboard.press("Enter");
	await page.waitForURL(/login/);
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password", { exact: true }).fill(password);
	await page.keyboard.press("Enter");
	await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
	await menu(page, "Business admin");
	await expect(page.getByText("Sign-ups per day")).toBeVisible();
	await inspect(page, "Business admin");

	const tabs = page.getByRole("navigation", { name: "Business admin" });
	await tabs.getByRole("link", { name: "People" }).click();
	await page.getByRole("searchbox", { name: "Name or email" }).fill(customer.email);
	await page.keyboard.press("Enter");
	await expect(page.getByRole("list", { name: "People" }).getByRole("listitem")).toHaveCount(1);
	await inspect(page, "Business admin");
	await page.getByRole("link", { name: customer.email }).click();
	await inspect(page, "Business admin");
	await page.getByRole("button", { name: "Suspend" }).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Suspend" }).click();
	await expect(page.getByText("Suspended since")).toBeVisible();
	await expect(page.getByRole("button", { name: "Restore" })).toBeFocused();

	await customer.page.goto("/account");
	await customer.page.waitForURL(/login/);
	const signIn = async () => {
		await customer.page.getByLabel("Email").fill(customer.email);
		await customer.page.getByLabel("Password", { exact: true }).fill(PASSWORD);
		await customer.page.keyboard.press("Enter");
	};
	await signIn();
	await expect(customer.page.getByText("This account is suspended")).toBeVisible();
	await page.getByRole("button", { name: "Restore" }).click();
	await expect(page.getByRole("button", { name: "Suspend" })).toBeVisible();
	await signIn();
	await expect(customer.page.getByRole("heading", { name: "Account", level: 1 })).toBeVisible();

	await tabs.getByRole("link", { name: "Workspaces" }).click();
	await inspect(page, "Business admin");
	await page.getByRole("link", { name: `Cleo ${info.project.name}` }).click();
	await expect(item(page, customer.email)).toBeVisible();
	await inspect(page, "Business admin");

	await tabs.getByRole("link", { name: "Emails" }).click();
	await inspect(page, "Business admin");
	await page.getByRole("link", { name: customer.email }).first().click();
	await expect(page.getByText(/Open this link/)).toBeVisible();
	await inspect(page, "Business admin");

	await tabs.getByRole("link", { name: "Admin log" }).click();
	for (const done of ["suspended", "restored"]) {
		await expect(item(page, `Boss ${done} Cleo (${customer.email})`)).toHaveCount(1);
	}
	await inspect(page, "Business admin");
});
