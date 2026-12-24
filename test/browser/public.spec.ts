import { expect, inspect, openMenu, test } from "./people";

const PAGES = {
	"/": /product/,
	"/pricing": "Pricing",
	"/terms": "Terms of service",
	"/privacy": "Privacy",
};

test("public pages arrive ready-made, and come alive without a flicker", async ({ meet }) => {
	const { page } = await meet("Ann");
	await page.addInitScript(() => localStorage.setItem("theme", "dark"));
	for (const [path, heading] of Object.entries(PAGES)) {
		const response = await page.request.get(path);
		const html = await response.text();
		expect(html).toContain("<h1");
		expect(html).toContain('<meta property="og:title"');
		expect(html).not.toContain("noindex");
		expect(response.headers()["content-security-policy"]).toContain("default-src 'none'");
		// The heading that came with the page is still the same element once React has taken over.
		await page.route(
			"**/assets/*.js",
			async (route) => {
				await page
					.getByRole("heading", { level: 1 })
					.evaluate((h1) => h1.setAttribute("data-first", ""));
				await route.continue();
			},
			{ times: 1 },
		);
		await page.goto(path);
		await expect(page.getByRole("combobox", { name: "Theme" })).toHaveValue("dark");
		await expect(page.locator("h1[data-first]")).toHaveCount(1);
		await inspect(page, heading);
	}
});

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
