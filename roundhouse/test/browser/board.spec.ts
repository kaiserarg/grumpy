import type { Page } from "@playwright/test";
import { expect, sound, test } from "./base.ts";

const column = (page: Page, name: string) => page.getByRole("region", { name: new RegExp(`^${name}`) });
const card = (page: Page, title: string) => page.getByRole("row", { name: new RegExp(title) });
const titles = (page: Page, name: string) =>
	column(page, name).locator("[data-slot=board-card] [data-slot=title]");
const open = async (page: Page, project = "timetable") => {
	await page.goto(`/board/${project}`);
	await expect(page.getByRole("heading", { name: "Board", level: 1 })).toBeVisible();
};
async function drag(page: Page, from: string, to: string) {
	const start = (await card(page, from).boundingBox())!;
	const end = (await card(page, to).boundingBox())!;
	await page.mouse.move(start.x + 60, start.y + 12);
	await page.mouse.down();
	await page.mouse.move(start.x + 80, start.y + 30, { steps: 4 });
	await page.mouse.move(end.x + 60, end.y + 4, { steps: 10 });
}

for (const [width, colorScheme] of [
	[1440, "light"],
	[1024, "dark"],
	[390, "dark"],
] as const)
	test(`board, ${width} wide, ${colorScheme}`, async ({ page }) => {
		await page.emulateMedia({ colorScheme });
		await page.setViewportSize({ width, height: 900 });
		await open(page);
		await expect(page.locator("[data-slot=board-card]:visible").first()).toBeVisible();
		await sound(page);
	});

test("says who is on what, what waits, and what needs a person", async ({ page }) => {
	await open(page);
	await expect(card(page, "Search harbours")).toContainText("Agent");
	await expect(card(page, "Search harbours")).toContainText("pnpm vitest run test/search.test.ts");
	await expect(card(page, "Show delays")).toContainText("After");
	await expect(card(page, "Upgrade to the new")).toContainText("Needs a yes");
	await expect(card(page, "Export the timetable")).toContainText("Ready for you");
	await expect(page.getByText("3 tasks need you")).toBeVisible();
	await expect(page.getByRole("link", { name: /Board/ }).locator("[data-slot=count]")).toBeVisible();
	// Pointing at one shows what it hangs on, both ways.
	await card(page, "Add a table for delays").hover();
	await expect(card(page, "Search harbours").locator("[data-slot=tie]")).toBeVisible();
	await expect(card(page, "Show delays").locator("[data-slot=tie]")).toBeVisible();
	await expect(card(page, "Map view").locator("[data-slot=tie]")).toHaveCount(0);
});

/** Tests may share a hub, so each moves a card of its own. */
async function idea(page: Page, title: string) {
	const made = await page.request.post("/api/board/projects/timetable/tasks", {
		data: { title, state: "idea" },
	});
	expect(made.ok()).toBe(true);
}
const comesBefore = (page: Page, one: string, other: string) =>
	expect
		.poll(async () => {
			const all = await titles(page, "Ready").allTextContents();
			return all.includes(one) && all.indexOf(one) < all.indexOf(other);
		})
		.toBe(true);

test("a card is dragged into place, and it is still there after a reload", async ({ page }) => {
	await idea(page, "Dragged card");
	await open(page);
	await drag(page, "Dragged card", "Add a table for delays");
	// Where it can't go says why.
	await expect(column(page, "Working")).toContainText("Agents take tasks from Ready by themselves.");
	await page.mouse.up();
	await comesBefore(page, "Dragged card", "Add a table for delays");
	await page.reload();
	await comesBefore(page, "Dragged card", "Add a table for delays");
	await drag(page, "Dragged card", "Retry uploads");
	await page.mouse.up();
	await comesBefore(page, "Dragged card", "Add a table for delays");
});

test("a card is moved with the keyboard alone, and from its menu", async ({ page }) => {
	await idea(page, "Keyboard card");
	await idea(page, "Menu card");
	await open(page);
	await card(page, "Keyboard card").focus();
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("Enter");
	await expect(page.locator(".board-drop").first()).toBeAttached();
	await page.keyboard.press("Tab");
	await page.keyboard.press("Enter");
	// Tab goes to the next column as a whole, which means: at its end.
	await comesBefore(page, "Write the setup guide for new people", "Keyboard card");
	await card(page, "Menu card").hover();
	await card(page, "Menu card")
		.getByRole("button", { name: /More for/ })
		.click();
	await page.getByRole("menuitem", { name: "Move to Ready" }).click();
	await comesBefore(page, "Write the setup guide for new people", "Menu card");
});

test("tasks are added one after the other without the mouse", async ({ page }) => {
	await open(page, "website");
	await expect(column(page, "Ready")).toContainText("Agents take tasks from the top");
	await page.keyboard.press("n");
	const field = page.getByLabel("New task");
	await field.pressSequentially("Write the front page");
	await page.keyboard.press("Enter");
	await expect(column(page, "Ready").getByRole("status")).toContainText("is added");
	await field.pressSequentially("Pick a font, not Inter");
	await page.keyboard.press("Enter");
	await expect(titles(page, "Ready")).toHaveText(["Write the front page", "Pick a font, not Inter"]);
	await page.keyboard.press("Escape");
	await expect(field).toHaveCount(0);
});

test("the first agents start only after saying what that means", async ({ page }) => {
	await open(page, "website");
	const agents = page.getByRole("textbox", { name: "Agents at work" });
	await page.getByRole("button", { name: /Increase/ }).click();
	const dialog = page.getByRole("dialog", { name: "Start an agent" });
	await expect(dialog).toContainText("What it costs");
	await expect(dialog).toContainText("this project has no checks yet");
	await dialog.getByRole("button", { name: "Not now" }).click();
	await expect(dialog).toHaveCount(0);
	await expect(agents).toHaveValue("0");
});

test.describe("on a phone", () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
	test("shows one column at a time, and moves cards from their menu", async ({ page }) => {
		await idea(page, "Phone card");
		await open(page);
		await expect(page.locator("[data-slot=board-column]:visible")).toHaveCount(1);
		await page.getByRole("radio", { name: /^Ideas/ }).click();
		await expect(card(page, "Phone card")).toBeVisible();
		await card(page, "Phone card")
			.getByRole("button", { name: /More for/ })
			.click();
		await page.getByRole("menuitem", { name: "Move to Ready" }).click();
		await expect(card(page, "Phone card")).toBeHidden();
		await page.getByRole("radio", { name: /^Ready/ }).click();
		await expect(card(page, "Phone card")).toBeVisible();
	});
});

test.describe("a project that is gone", () => {
	test.use({ mayRefuse: true });
	test("says so and leads back", async ({ page }) => {
		await page.goto("/board/nope");
		await expect(page.getByRole("alert")).toContainText("There is no such project.");
		await page.getByRole("button", { name: "Go to your projects" }).click();
		await expect(page).toHaveURL(/\/board\/(?!nope)\w+/);
	});
});

for (const [width, colorScheme] of [
	[1280, "light"],
	[390, "dark"],
] as const)
	test(`project settings, ${width} wide, ${colorScheme}`, async ({ page }) => {
		await page.emulateMedia({ colorScheme });
		await page.setViewportSize({ width, height: 900 });
		await open(page, "yard-signs");
		await page.getByRole("button", { name: "See the output" }).click();
		const dialog = page.getByRole("dialog", { name: "Project settings" });
		await expect(dialog.getByText("getaddrinfo EAI_AGAIN")).toBeVisible();
		await sound(page);
	});

test("a project's settings are changed, and it is taken off the board", async ({ page }) => {
	await open(page, "yard-signs");
	const settings = page.getByRole("button", { name: "Project settings" });
	const dialog = page.getByRole("dialog", { name: "Project settings" });
	await settings.click();
	await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
	await dialog.getByLabel("Checks", { exact: true }).fill("npm test");
	await expect(dialog.getByText("Save to try the new commands")).toBeVisible();
	await dialog.getByRole("button", { name: /Who works/ }).click();
	await page.getByRole("option", { name: "Claude Code" }).click();
	await expect(dialog.getByText("picks its own model")).toBeVisible();
	await dialog.getByText("I look at the work before it lands").click();
	await dialog.getByRole("button", { name: "Save" }).click();
	await expect(dialog).toBeHidden();
	await page.reload();
	await settings.click();
	await expect(dialog.getByLabel("Checks", { exact: true })).toHaveValue("npm test");
	await expect(dialog.getByRole("button", { name: /Who works/ })).toContainText("Claude Code");
	await expect(dialog.getByRole("switch", { name: /before it lands/ })).not.toBeChecked();
	await expect(dialog.getByText("Will be tried on main")).toBeVisible();

	await dialog.getByRole("button", { name: "Take off the board" }).click();
	const sure = page.getByRole("dialog", { name: "Take yard-signs off the board?" });
	await expect(sure.getByRole("button", { name: "Keep it" })).toBeFocused();
	await sure.getByRole("button", { name: "Take it off" }).click();
	// To another project, whichever comes first.
	await expect(page).toHaveURL(/\/board\/(?!yard-signs)[\w-]+$/);
	await expect(page.getByText("yard-signs is off the board.")).toBeVisible();
	await page.getByRole("button", { name: "Project", exact: false }).first().click();
	await expect(page.getByRole("option", { name: "website" })).toBeVisible();
	await expect(page.getByRole("option", { name: "yard-signs" })).toHaveCount(0);
});
