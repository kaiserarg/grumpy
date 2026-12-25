import { expect, sound, test } from "./base.ts";

for (const [width, colorScheme] of [
	[1440, "light"],
	[390, "dark"],
] as const)
	test(`all projects, ${width} wide, ${colorScheme}`, async ({ page }) => {
		await page.emulateMedia({ colorScheme });
		await page.setViewportSize({ width, height: 900 });
		await page.goto("/board/overview");
		await expect(page.getByRole("heading", { name: "Needs you" })).toBeVisible();
		await sound(page);
	});

test("all projects: reached from the board, says what waits, and draws a line at the last visit", async ({
	page,
}) => {
	await page.goto("/board/timetable");
	await page.getByRole("button", { name: /Project$/ }).click();
	await page.getByRole("option", { name: /All projects/ }).click();
	await expect(page).toHaveURL(/board\/overview/);
	const row = (name: RegExp) => page.getByRole("row", { name });
	await expect(row(/Upgrade to the new date library/).first()).toContainText("Needs a yes");
	await expect(row(/Say which port is taken/)).toContainText("It names the program");
	await expect(row(/Move to port 9000/)).toHaveCount(0);
	await expect(page.getByText("You were here")).toHaveCount(0);
	await page.getByRole("radio", { name: "7 days" }).click();
	await expect(row(/Move to port 9000/)).toBeVisible();
	// As if this browser had it open five hours ago.
	await page.goto("/settings");
	await page.evaluate(() =>
		localStorage.setItem(
			"roundhouse.overview",
			JSON.stringify({ seen: new Date(Date.now() - 5 * 3_600_000).toISOString() }),
		),
	);
	await page.goto("/board/overview");
	await page.getByRole("radio", { name: "7 days" }).click();
	await expect(row(/You were here, 5 h ago/)).toBeVisible();
	await row(/Say which port is taken/)
		.getByRole("link")
		.click();
	await expect(page).toHaveURL(/board\/timetable\/\d+/);
});

test("a repeating task is added, changed, made now, and turned off", async ({ page }) => {
	await page.goto("/board/website");
	await page.getByRole("button", { name: "Repeating" }).click();
	const task = page.getByRole("textbox", { name: "Task" });
	await task.fill("Check the links");
	await page.getByRole("button", { name: /Days/ }).click();
	await page.getByRole("option", { name: "On weekdays" }).click();
	await page.getByLabel("Time", { exact: true }).fill("05:30");
	await page.getByRole("button", { name: "Add it" }).click();
	// The board behind it has rows too.
	const dialog = page.getByRole("dialog");
	const row = dialog.getByRole("row", { name: /Check the links/ });
	await expect(row).toContainText("On weekdays, 05:30");
	await expect(row).toContainText("Never yet");
	const more = async (item: string) => {
		await page.getByRole("button", { name: "More for Check the links" }).click();
		await page.getByRole("menuitem", { name: item }).click();
	};
	await more("Add the task now");
	await expect(row).toContainText("#1 ready");
	await more("Turn off");
	await expect(row).toContainText("Off");
	await more("Change");
	await task.fill("Check all links");
	await page.getByRole("button", { name: "Save" }).click();
	await expect(dialog.getByRole("row", { name: /Check all links/ })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("region", { name: /^Ready/ })).toContainText("Check the links");
});

test("agents can be held to the night", async ({ page }) => {
	await page.goto("/board/website");
	const open = () => page.getByRole("button", { name: "Project settings" }).click();
	await open();
	await page.getByRole("button", { name: /When agents start/ }).click();
	await page.getByRole("option", { name: /Between two times/ }).click();
	await page.getByLabel("To", { exact: true }).fill("22:00");
	await expect(page.getByText("Choose another time")).toBeVisible();
	await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
	await page.getByLabel("To", { exact: true }).fill("06:15");
	await page.getByRole("button", { name: "Save" }).click();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await open();
	await expect(page.getByLabel("To", { exact: true })).toHaveValue("06:15");
});
