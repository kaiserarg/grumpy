import type { Page } from "playwright/test";
import { codeAt, stepAt } from "../../src/worker/totp";
import { accessible, expect, inspect, PASSWORD, test } from "./people";

const code = (secret: string, shift = 0) => codeAt(secret, stepAt(Date.now()) + shift);

async function givePassword(page: Page, email: string) {
	await page.goto("/login");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page.getByRole("heading", { name: "Enter your code" })).toBeVisible();
}
const signedIn = (page: Page) => expect(page.getByRole("heading", { name: "Home" })).toBeVisible();

test("turn on two-step sign-in, and sign in with the app and with a recovery code", async ({
	meet,
}) => {
	const { page, email } = await meet("Ann", { workspace: "Ann Co" });
	await page.goto("/account/security");
	await page.getByRole("button", { name: "Turn on…" }).click();
	await page.getByRole("alertdialog").getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Continue" }).click();
	const connect = page.getByRole("dialog", { name: "Connect your app" });
	await expect(connect.getByRole("img", { name: /QR code/ })).toBeVisible();
	await accessible(page, "dark");
	await accessible(page, "light");
	const secret = (await connect.locator(".font-mono").innerText()).replaceAll(" ", "");
	await connect.getByLabel("Code from the app").fill("000000");
	await connect.getByRole("button", { name: "Turn on" }).click();
	await expect(connect.getByRole("alert")).toContainText("That code isn't right");
	await connect.getByLabel("Code from the app").fill(await code(secret));
	await connect.getByRole("button", { name: "Turn on" }).click();

	const save = page.getByRole("dialog", { name: "Save your recovery codes" });
	await expect(save.getByRole("listitem")).toHaveCount(8);
	const codes = await save.getByRole("listitem").allInnerTexts();
	await page.keyboard.press("Escape");
	await accessible(page, "light");
	const download = page.waitForEvent("download");
	await save.getByRole("link", { name: "Download" }).click();
	expect((await download).suggestedFilename()).toBe("recovery-codes.txt");
	await save.getByRole("button", { name: "I've saved them" }).click();
	await expect(page.getByText("You have 8 recovery codes left")).toBeVisible();

	await expect(page.getByRole("button", { name: "Make new recovery codes…" })).toBeFocused();

	const other = await meet("Other");
	await givePassword(other.page, email);
	await inspect(other.page, "Enter your code");
	await other.page.screenshot({});
	await other.page.getByLabel("Code").fill(await code(secret, 1));
	await other.page.getByRole("button", { name: "Sign in" }).click();
	await signedIn(other.page);

	const third = await meet("Third");
	await givePassword(third.page, email);
	await third.page.getByRole("button", { name: "I don't have my phone" }).click();
	await third.page.getByLabel("Recovery code").fill(codes[0] ?? "");
	await third.page.getByRole("button", { name: "Sign in" }).click();
	await signedIn(third.page);

	await page.reload();
	await page.screenshot({
		fullPage: true,
	});
	await expect(page.getByText("You have 7 recovery codes left")).toBeVisible();
	await page.getByRole("button", { name: "Turn off…" }).click();
	await page.getByRole("alertdialog").getByLabel("Password").fill(PASSWORD);
	await page.getByRole("button", { name: "Turn off", exact: true }).click();
	await expect(page.getByRole("button", { name: "Turn on…" })).toBeFocused();
});

test("an easy password is refused with a hint", async ({ meet }) => {
	const { page } = await meet("Bo");
	await page.goto("/signup");
	await page.getByLabel("Your name").fill("Bo");
	await page.getByLabel("Workspace name").fill("Bo Co");
	await page.getByLabel("Email").fill("bo@example.com");
	await page.getByLabel(/Password/).fill("password123");
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(page.getByRole("alert")).toContainText("Try three or four words");
});
