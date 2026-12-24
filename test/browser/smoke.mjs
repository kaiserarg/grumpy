// Clicks through sign-up, inviting and settings in a real browser.
// Usage: pnpm dev, then: node test/browser/smoke.mjs [base URL] [screenshot folder]
import assert from "node:assert/strict";
import { chromium } from "playwright";

const [base = "http://localhost:5173", shots] = process.argv.slice(2);
const executablePath = process.env.CHROMIUM_PATH || undefined;
const browser = await chromium.launch({ executablePath });
const problems = [];

async function person() {
	const context = await browser.newContext({ viewport: { width: 1100, height: 700 } });
	const page = await context.newPage();
	page.on("pageerror", (error) => problems.push(error.message));
	return page;
}
const shot = (page, name) => shots && page.screenshot({ path: `${shots}/${name}.png` });
const email = (name) => `${name}-${Date.now()}@example.com`;

const owner = await person();
await owner.goto(base);
await owner.getByRole("link", { name: "Create an account" }).click();
await owner.getByLabel("Your name").fill("Ann");
await owner.getByLabel("Workspace name").fill("Ann Co");
await owner.getByLabel("Email").fill(email("ann"));
await owner.getByLabel(/Password/).fill("correct horse battery");
await shot(owner, "signup");
await owner.getByRole("button", { name: "Create account" }).click();
await owner.getByRole("heading", { name: "Home" }).waitFor();

await owner.getByRole("link", { name: "Settings" }).click();
await owner.getByRole("link", { name: "Members" }).click();
await owner.getByRole("button", { name: "Invite people" }).click();
await owner.getByRole("button", { name: "Create link" }).click();
const link = await owner.getByRole("textbox", { name: "Invite link" }).inputValue();

await owner.keyboard.press("Escape");
const guest = await person();
await guest.goto(link);
await guest.getByRole("heading", { name: "Join Ann Co" }).waitFor();
await guest.getByLabel("Your name").fill("Bo");
await guest.getByLabel("Email").fill(email("bo"));
await guest.getByLabel(/Password/).fill("correct horse battery");
await guest.getByRole("button", { name: "Create account" }).click();
await guest.getByRole("heading", { name: "Home" }).waitFor();

await owner.reload();
await owner.getByText("Bo", { exact: true }).waitFor();
await shot(owner, "members");
await owner.getByRole("link", { name: "General" }).click();
await owner.getByLabel("Workspace name").fill("Ann & Co");
await owner.getByRole("button", { name: "Save" }).click();
await owner.getByRole("button", { name: "Switch workspace" }).getByText("Ann & Co").waitFor();
await owner.getByRole("button", { name: "Sign out" }).click();
await owner.getByRole("heading", { name: "Sign in" }).waitFor();

await browser.close();
assert.deepEqual(problems, []);
console.log("OK");
