import type { Page } from "@playwright/test";
import { expect, sound, test } from "./base.ts";

test("eight tabs work, hear of changes, and go on when the first one is closed", async ({
	page,
	context,
}) => {
	const general = async (tab: Page) => {
		await tab.goto("/settings/general");
		await expect(tab.getByRole("radio", { name: "Replace" })).toBeVisible();
	};
	await general(page);
	const tabs: Page[] = [];
	// A browser gives one address six connections. A stream for each tab would leave none for these.
	for (let i = 0; i < 7; i++) {
		tabs.push(await context.newPage());
		await general(tabs[i]!);
	}
	const [first, second] = [tabs[0]!, tabs[6]!];
	await first.getByRole("radio", { name: "Warn" }).click({ force: true });
	await expect(second.getByRole("radio", { name: "Warn" })).toBeChecked();
	await page.close();
	await first.getByRole("radio", { name: "Off" }).click({ force: true });
	await expect(second.getByRole("radio", { name: "Off" })).toBeChecked();
});

test("a server that still loads its model is said on the first page", async ({ page }) => {
	const real = await (await page.request.get("/api/models")).json();
	const [local] = real.providers.filter((one: { local: boolean }) => one.local);
	const loading = { ...local, id: "llama-cpp", name: "llama.cpp", enabled: true, health: "loading" };
	await page.route(/\/api\/models(\/look)?$/, (route) =>
		route.fulfill({ json: { ...real, providers: [loading], models: [], offers: [] } }),
	);
	await page.goto("/welcome");
	await expect(page.getByRole("row", { name: /llama\.cpp/ })).toContainText("Loading its model");
	await expect(page.getByRole("button", { name: "Skip for now" })).toBeVisible();
	await sound(page);
	await page.goto("/chat");
	await expect(page.getByText("llama.cpp is loading its model")).toBeVisible();
});

test("checks that fail on main can be given to an agent", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	let mend: number | null = null;
	const real = await (await page.request.get("/api/board/projects/timetable")).json();
	const trial = { id: 1, state: "failed", reason: "checks" };
	await page.route("**/api/board/projects/timetable", (route) =>
		route.fulfill({ json: { ...real, project: { ...real.project, trial, mend } } }),
	);
	await page.route("**/api/board/projects/timetable/mend", (route) => {
		mend = 7;
		return route.fulfill({ status: 201, json: {} });
	});
	await page.goto("/board/timetable");
	const words = page.getByText("The checks fail on main as it is");
	await expect(words).toBeVisible();
	expect((await words.boundingBox())!.height, "not squeezed by the buttons").toBeLessThan(60);
	await sound(page);
	await page.getByRole("button", { name: "Let an agent fix it" }).click();
	await expect(page.getByRole("link", { name: "Task 7" })).toBeVisible();
	await expect(page.getByRole("button", { name: "Let an agent fix it" })).toHaveCount(0);
});

test("a browser that isn't signed in reads how to, and goes on once it is", async ({ browser, baseURL }) => {
	const context = await browser.newContext({ baseURL });
	const page = await context.newPage();
	await page.goto("/in?t=used-before");
	await expect(page.getByRole("heading", { name: "This browser isn't signed in" })).toBeVisible();
	await sound(page);
	await (await context.newPage()).goto("/test-sign-in");
	await expect(page.getByRole("heading", { name: "isn't signed in" })).toHaveCount(0);
	await context.close();
});

test("a hub that stopped is said, and a page that couldn't load comes by itself", async ({ page }) => {
	await page.goto("/settings/general");
	await expect(page.getByRole("radio", { name: "Replace" })).toBeVisible();
	const gone = await page.context().newPage(); // not the watched one: browsers log every failed request
	await page.close();
	await gone.goto("/settings/general");
	let down = true;
	await gone.route("**/*", (route) => (down ? route.abort() : route.continue()));
	await gone.getByRole("link", { name: "Usage" }).click();
	await expect(gone.getByRole("heading", { name: "This page isn't here yet" })).toBeVisible();
	await sound(gone);
	down = false;
	await expect(gone.getByRole("heading", { name: "Usage", level: 1 })).toBeVisible();
});
