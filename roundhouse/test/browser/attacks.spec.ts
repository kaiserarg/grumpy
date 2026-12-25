import { expect, test } from "./base.ts";

test("an answer full of tricks runs nothing, loads nothing from elsewhere, and doesn't break the page", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const elsewhere: string[] = [];
	page.on("request", (request) => {
		if (!/^(http:\/\/127\.0\.0\.1|data:|blob:)/.test(request.url())) elsewhere.push(request.url());
	});
	page.on("dialog", (dialog) => {
		elsewhere.push(`dialog: ${dialog.message()}`);
		void dialog.dismiss();
	});
	const tricks = [
		'<img src=x onerror="alert(1)"><script>alert(2)</script><svg onload=alert(3)>',
		"![seen](https://evil.example/seen.png)",
		"[press](javascript:alert(4)) [![x](https://evil.example/b.png)](data:text/html,<script>alert(5)</script>)",
		'<iframe src="https://evil.example"></iframe><style>@import "https://evil.example/a.css"</style>',
		"Last words.",
	].join("\n\n");
	await page.goto("/chat");
	// Asked by the page's own means, so that the title and the list of conversations get it too.
	const box = page.getByRole("textbox", { name: "Message", exact: true });
	await box.fill(tricks);
	await box.press("Enter");
	const answer = page.getByRole("article", { name: "Answer" });
	await expect(answer).toContainText("Last words.");
	// Too deep for the parser: shown as written. It once took the whole conversation down, for good.
	await box.fill(`${"> ".repeat(8000)}\n\nThe end.`);
	await box.press("Enter");
	await expect(answer.last()).toContainText("The end.");
	await page.reload();
	await expect(answer).toHaveCount(2);
	await expect(answer.last()).toContainText("The end.");
	await expect(answer.locator("img, script, svg image, iframe, style")).toHaveCount(0);
	expect(await answer.locator("a").evaluateAll((all) => all.map((a) => a.getAttribute("href")))).toEqual(
		expect.arrayContaining(["https://evil.example/seen.png"]),
	);
	await expect(answer.locator('a:not([href^="https:"])')).toHaveCount(0);
	expect(elsewhere).toEqual([]);
});
