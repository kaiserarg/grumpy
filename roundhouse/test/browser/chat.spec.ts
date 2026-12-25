import type { Page } from "@playwright/test";
import { expect, sound, test } from "./base.ts";

const box = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const ask = async (page: Page, text: string) => {
	await box(page).fill(text);
	await box(page).press("Enter");
};
const answers = (page: Page) => page.getByRole("article", { name: "Answer" });

test("asks, answers, and is still there after a reload", async ({ page }) => {
	await page.goto("/chat");
	await ask(page, "What is a turntable for?");
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("What is a turntable for?");
	await expect(answers(page)).toContainText("heard: What is a turntable for?");
	await expect(box(page)).toBeFocused();
	await expect(box(page)).toHaveValue("");
	await page.reload();
	await expect(answers(page)).toContainText("heard: What is a turntable for?");
	await box(page).fill("one");
	await box(page).press("Shift+Enter");
	await expect(box(page)).toHaveValue("one\n");
});

test("two tabs agree, closing one loses nothing, and Escape keeps what was written", async ({
	page,
	context,
}) => {
	await page.goto("/chat");
	await ask(page, "slow please");
	await expect(page.getByRole("article", { name: "Answer" })).toContainText("and and and");
	const other = await context.newPage();
	await other.goto(page.url());
	await expect(answers(other)).toContainText("and and and");
	await page.goto("/board");
	const before = (await answers(other).locator(".chat-prose").innerText()).length;
	await expect
		.poll(async () => (await answers(other).locator(".chat-prose").innerText()).length)
		.toBeGreaterThan(before + 20);
	await page.goto(other.url());
	await expect(page.getByText("is writing")).toBeVisible();
	await other.keyboard.press("Escape");
	await expect(other.getByText("You stopped this answer.")).toBeVisible();
	await expect(page.getByText("You stopped this answer.")).toBeVisible();
	expect(await answers(page).locator(".chat-prose").innerText()).toBe(
		await answers(other).locator(".chat-prose").innerText(),
	);
});

test("the last message is edited with the up arrow, and that can be undone", async ({ page }) => {
	await page.goto("/chat");
	await ask(page, "first words");
	await expect(answers(page)).toContainText("heard: first words");
	await box(page).press("ArrowUp");
	const editor = page.getByRole("textbox", { name: "Edit your message" });
	await expect(editor).toBeFocused();
	await editor.fill("second words");
	await editor.press("Enter");
	await expect(answers(page)).toContainText("heard: second words");
	await expect(page.getByRole("article")).toHaveCount(2);
	await page.getByRole("button", { name: "Undo" }).click();
	await expect(answers(page)).toContainText("heard: first words");
	await expect(page.getByRole("article")).toHaveCount(2);
});

test("a model is found by name, and a private conversation offers only local ones", async ({ page }) => {
	await page.goto("/chat");
	await page.getByRole("button", { name: "Model: Auto" }).click();
	await page.getByRole("searchbox", { name: "Search models" }).fill("haiku");
	await expect(page.getByRole("menuitemradio")).toHaveCount(1);
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	await expect(page.getByRole("button", { name: "Model: Claude Haiku 5.5" })).toBeVisible();
	await ask(page, "hello");
	await expect(answers(page)).toContainText("claude-haiku-5-5 heard: hello");
	await page.getByText("Keep this on my machine").click();
	await page.getByRole("button", { name: "Model: Auto" }).click();
	await expect(page.getByRole("menuitemradio", { name: /Qwen3/ })).toBeVisible();
	await expect(page.getByRole("menuitemradio", { name: /Claude/ })).toHaveCount(0);
	await page.keyboard.press("Escape");
	await page.getByRole("button", { name: "Try again" }).click();
	await page.getByRole("menuitem", { name: /Qwen3/ }).click();
	await expect(answers(page)).toContainText("qwen3:1.7b heard: hello");
});

test("a picture is pasted, seen, and needs a model that sees", async ({ page }) => {
	await page.goto("/chat");
	await box(page).evaluate(async (at) => {
		const canvas = document.createElement("canvas");
		canvas.width = 3000;
		canvas.height = 1000;
		canvas.getContext("2d")!.fillRect(0, 0, 900, 900);
		const blob = await new Promise<Blob>((resolve) => canvas.toBlob((one) => resolve(one!)));
		const clipboardData = new DataTransfer();
		clipboardData.items.add(new File([blob], "shot.png", { type: "image/png" }));
		at.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
	});
	await expect(page.getByAltText("1 to send")).toBeVisible();
	await page.getByRole("button", { name: "Model: Auto" }).click();
	await page.getByRole("menuitemradio", { name: /Haiku/ }).click();
	await expect(page.getByText("can't see images")).toBeVisible();
	await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
	await page.getByRole("button", { name: "Use Auto" }).click();
	await page.getByRole("button", { name: "Send" }).click();
	const sent = page.getByAltText("1 you sent");
	await expect(sent).toBeVisible();
	// In view before it has loaded, on a busy machine.
	await expect.poll(() => sent.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(2000);
});

test("rename, delete and undo", async ({ page }) => {
	await page.goto("/chat");
	await ask(page, "something to delete");
	const heading = page.getByRole("heading", { level: 1 });
	await expect(heading).toHaveText("Something to delete");
	const more = page.getByRole("main").getByRole("button", { name: "More for Something to delete" }).last();
	await more.click();
	await page.getByRole("menuitem", { name: "Rename" }).click();
	await page.getByRole("textbox", { name: "Name" }).fill("Kept after all");
	await page.keyboard.press("Enter");
	await expect(heading).toHaveText("Kept after all");
	await page.getByRole("button", { name: "More for Kept after all" }).last().click();
	await page.getByRole("menuitem", { name: "Delete" }).click();
	await expect(heading).toHaveText("Chat");
	await expect(page.getByRole("link", { name: "Kept after all" })).toHaveCount(0);
	await page.getByRole("button", { name: "Undo" }).click();
	await expect(heading).toHaveText("Kept after all");
	await page.getByRole("searchbox", { name: "Search conversations" }).fill("heard: something to delete");
	await expect(page.getByRole("link", { name: "Kept after all" })).toBeVisible();
	await expect(page.getByRole("link", { name: /Basel/ })).toHaveCount(0);
});

test("code can be copied and wrapped, and thumbs stay", async ({ page, context }) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.goto("/chat/demo");
	const code = page.locator("figure.code").nth(1);
	await code.getByRole("button", { name: "Copy" }).click();
	await expect(code.getByRole("button", { name: "Copied" })).toBeVisible();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
		"CREATE INDEX events_user_at ON events (user_id, at DESC);",
	);
	await code.getByRole("button", { name: "Wrap lines" }).click();
	await expect(code.locator("pre")).toHaveCSS("white-space", "pre-wrap");
	const link = page.getByRole("link", { name: "query planner documentation" });
	await expect(link).toHaveAttribute("rel", "noopener noreferrer");
	const thumb = page.getByRole("button", { name: "Good answer" }).last();
	await thumb.click();
	await expect(thumb).toHaveAttribute("aria-pressed", "true");
	await page.reload();
	await expect(thumb).toHaveAttribute("aria-pressed", "true");
	await thumb.click();
	await expect(thumb).toHaveAttribute("aria-pressed", "false");
});

test("a 20,000 word answer stays smooth, and leaves a reader where they are", async ({ page }) => {
	test.setTimeout(60_000);
	await page.goto("/chat");
	await page.evaluate(() => {
		const long: number[] = [];
		Object.assign(window, { long });
		new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) long.push(entry.duration);
		}).observe({ entryTypes: ["longtask"] });
	});
	await ask(page, "write:20000");
	const scroll = page.locator("[data-slot=chat-scroll]");
	const left = () => scroll.evaluate((at) => at.scrollHeight - at.scrollTop - at.clientHeight);
	await expect.poll(() => scroll.evaluate((at) => at.scrollHeight)).toBeGreaterThan(6000);
	await expect.poll(left).toBeLessThan(400);
	await scroll.hover();
	// A few pixels up, as a finger does it, are enough to be left alone, though that is still close to the end.
	await scroll.evaluate((at) => at.scrollBy(0, -10));
	await expect.poll(left).toBeGreaterThan(600);
	const top = () => scroll.evaluate((one) => one.scrollTop);
	const before = await top();
	await page.mouse.wheel(0, -1500);
	// The browser scrolls a moment later. Without waiting, that would look like the answer moving the reader.
	await expect.poll(top).toBe(before - 1500);
	await expect(page.getByRole("button", { name: "Newest" })).toBeVisible();
	// It has to be in the middle of it, or this shows nothing.
	await expect(page.getByText("is writing")).toBeVisible();
	const at = await top();
	await expect(page.getByText("is writing")).toHaveCount(0, { timeout: 40_000 });
	expect(Math.abs((await top()) - at)).toBeLessThan(3);
	await page.getByRole("button", { name: "Newest" }).click();
	await expect.poll(left).toBeLessThan(2);
	const long = await page.evaluate(() => (window as unknown as { long: number[] }).long);
	console.log(`long tasks: ${long.length}, longest ${Math.max(0, ...long)} ms`);
	expect(Math.max(0, ...long)).toBeLessThan(1500);
});

for (const colorScheme of ["light", "dark"] as const) {
	for (const width of [1440, 390]) {
		test(`a conversation, ${width} wide, ${colorScheme}`, async ({ page }) => {
			await page.emulateMedia({ colorScheme });
			await page.setViewportSize({ width, height: 900 });
			await page.goto("/chat/demo");
			await page.getByRole("button", { name: /Claude Opus 5.6.*Why this model/ }).click();
			await expect(page.getByText("Best at code for you")).toBeVisible();
			await sound(page);
			if (width === 390) {
				await page.getByRole("button", { name: "Menu" }).click();
				await expect(page.getByRole("link", { name: /Basel/ })).toBeVisible();
				await sound(page);
				await page.getByRole("link", { name: /Basel/ }).click();
				await expect(page.getByRole("heading", { level: 1 })).toContainText("Basel");
			}
		});
	}
}
