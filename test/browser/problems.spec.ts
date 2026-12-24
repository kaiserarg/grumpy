import { expect, test } from "./people";

test("a page that breaks offers a way back, and the owner gets to know", async ({ page }) => {
	await page.route("**/assets/Contact-*.js", (route) =>
		route.fulfill({
			contentType: "text/javascript",
			body: 'export function Contact() { throw new Error("Broken on purpose"); }',
		}),
	);
	await page.goto("/pricing");
	const report = page.waitForResponse("**/api/problems");
	await page.getByRole("link", { name: "Contact" }).click();
	await expect(page.getByRole("heading", { name: "Something went wrong" })).toBeVisible();
	const sent = await report;
	expect(sent.status()).toBe(201);
	expect(sent.request().postDataJSON()).toMatchObject({
		place: "/contact",
		message: "Error: Broken on purpose",
	});
	await page.getByRole("link", { name: "Go to the start page" }).click();
	await expect(page.getByRole("link", { name: "Create an account" })).toBeVisible();
});
