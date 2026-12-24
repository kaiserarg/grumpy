import { type Browser, test as base, expect, type Page } from "playwright/test";
import type { connectAgent } from "./agent";
import { type Stage, startStage } from "./stage";

export { expect };

/** Everything is real here: the app, the connector, Postgres, the agent's client and a phone's browser. */
export const test = base.extend<object, { stage: Stage; phone: Page }>({
	stage: [
		// biome-ignore lint/correctness/noEmptyPattern: Playwright wants the pattern
		async ({}, use) => {
			const port = process.env.PORT ? Number(process.env.PORT) : undefined;
			const stage = await startStage({ port, say: console.log });
			await use(stage);
			await stage.stop();
		},
		{ scope: "worker", timeout: 4 * 60_000 },
	],
	/** Signed in and paired, as after setup. */
	phone: [
		async ({ browser, stage }, use) => {
			const page = await openPhone(browser, stage.url);
			await signIn(page, stage);
			await pair(page, stage);
			await use(page);
			await page.context().close();
		},
		{ scope: "worker", timeout: 2 * 60_000 },
	],
});

/** The orders that are stuck, and what would free them. */
export const PENDING = [{ column: "status", is: "=", value: "pending" }];
export const PAID = { status: "paid", paid_at: "2026-12-24T10:00:00Z" };

type Agent = Awaited<ReturnType<typeof connectAgent>>;

/** Asks for a change, which must wait for a person. Returns the operation's id. */
export async function ask(agent: Agent, tool: string, input: Record<string, unknown>) {
	const { text } = await agent.call(tool, input);
	expect(text).toMatch(/waiting/i);
	return text.match(/Operation: (\S+)/)?.[1] as string;
}

export async function openFromInbox(page: Page, stage: Stage, operationId: string) {
	await page.goto(`${stage.url}/w/${stage.workspaceId}/approvals`);
	await page.locator(`a[href$="/approvals/${operationId}"]`).click();
}

/** Opens the change from the history, and asks to undo it. That opens the undo, which waits too. */
export async function undoFromHistory(page: Page, stage: Stage, operationId: string) {
	await page.goto(`${stage.url}/w/${stage.workspaceId}/history`);
	await page.locator(`a[href$="/approvals/${operationId}"]`).first().click();
	// The list has undo buttons of its own.
	await expect(page.getByRole("heading", { name: "What changed" })).toBeVisible();
	await page.getByRole("button", { name: /^Undo/ }).click();
	await page.getByRole("button", { name: "Prepare the undo" }).click();
	await expect(page).not.toHaveURL(new RegExp(operationId));
}

/** Every order as Postgres writes it, so that any difference in any value shows. */
export async function orders(stage: Stage) {
	const rows = await stage.shop<{ row: string }>("SELECT o::text AS row FROM orders o ORDER BY id");
	return rows.map(({ row }) => row);
}

/** Reads the sentence, presses Approve, and waits until it is done. */
export async function approve(page: Page, sentence: RegExp) {
	await expect(page.getByRole("heading", { name: sentence, level: 2 })).toBeVisible();
	const button = page.getByRole("button", { name: "Approve" });
	// It stays off until everything was shown, or the person says that a part is enough.
	const partIsEnough = page.getByRole("checkbox");
	// The server says within half a minute that it accepts a new phone.
	await expect(button).toBeVisible({ timeout: 45_000 });
	if (await partIsEnough.isVisible()) await partIsEnough.check();
	await button.click();
	await expect(page.getByText("Done", { exact: true }).first()).toBeVisible();
}

export async function openPhone(browser: Browser, baseURL: string) {
	const context = await browser.newContext({
		baseURL,
		viewport: { width: 390, height: 844 },
		isMobile: true,
		hasTouch: true,
	});
	return context.newPage();
}

export async function signIn(page: Page, { email, password }: Stage) {
	await page.goto("/login");
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(password);
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page).toHaveURL(/\/w\//);
}

/** Pairs this browser, and accepts it on the server with the command the page shows. */
export async function pair(page: Page, stage: Stage) {
	await page.goto(`/w/${stage.workspaceId}/settings/devices`);
	await page.getByRole("button", { name: "Pair this browser" }).click();
	const command = page.getByText(/devices accept/).first();
	await expect(command).toBeVisible();
	const publicKey = (await command.innerText()).match(/accept\s+([\w-]{80,})/)?.[1] as string;
	await stage.airlock("devices", "accept", publicKey, "--name", "Phone", "--yes");
}
