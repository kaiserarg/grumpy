import { expect, inspect, openMenu, test } from "./people";

const PAGES = {
	"/": /coding agents/,
	"/demo": "An agent fixes 37 orders, and you decide",
	"/limits": "What this does not protect",
	"/pricing": "Pricing",
	"/terms": "Terms of service",
	"/privacy": "Privacy",
	"/contact": "Contact",
};

for (const [path, heading] of Object.entries(PAGES)) {
	test(`${path} arrives ready-made, and comes alive without a flicker`, async ({ meet }) => {
		const { page } = await meet("Ann");
		const response = await page.request.get(path);
		const html = await response.text();
		expect(html).toContain("<h1");
		expect(html).toContain('<meta property="og:title"');
		expect(html).not.toContain("noindex");
		expect(response.headers()["content-security-policy"]).toContain("default-src 'none'");

		await page.addInitScript(() => localStorage.setItem("theme", "dark"));
		const h1 = page.getByRole("heading", { level: 1 });
		// The heading that came with the page has to be the same one once React has taken over.
		await page.route(
			"**/assets/*.js",
			async (route) => {
				await h1.evaluate((element) => element.setAttribute("data-first", ""));
				await route.continue();
			},
			{ times: 1 },
		);
		await page.goto(path);
		await expect(page.getByRole("combobox", { name: "Theme" })).toHaveValue("dark");
		await expect(page.locator("h1[data-first]")).toHaveCount(1);
		await inspect(page, heading);
	});
}

test("other addresses start the app, and stay out of search engines", async ({ meet }) => {
	const { page, workspaceId } = await meet("Ann", { workspace: "Ann Co" });
	for (const path of ["/", "/login", `/w/${workspaceId}`, "/nowhere"]) {
		const html = await (await page.request.get(path)).text();
		expect(html, path).toContain("noindex");
		expect(html, path).not.toContain("<h1");
	}
	await page.goto("/");
	await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
	await openMenu(page);
	await page.getByRole("button", { name: "Sign out" }).click();
	await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
	await page.goto("/");
	await expect(page.getByRole("link", { name: "Create an account" })).toBeVisible();
	expect(await (await page.request.get("/robots.txt")).text()).toContain("Disallow: /w/");
});
