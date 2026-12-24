import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectAgent } from "./agent";
import { approve, ask, expect, test } from "./phone";

/** Only what is on the screens is used, as somebody would who has never seen this before. */
test("from sign-up to a first approved change, following Home's three steps", async ({
	browser,
	stage,
}) => {
	const context = await browser.newContext({
		baseURL: stage.url,
		viewport: { width: 1280, height: 900 },
		isMobile: false,
		hasTouch: false,
	});
	const page = await context.newPage();
	const setup = page.getByRole("region", { name: "Setup" });
	const goHome = () =>
		page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home" }).click();
	const bare = stage.bareServer("new");

	await page.goto("/signup");
	await page.getByLabel("Your name").fill("New Person");
	await page.getByLabel("Email").fill(`new-${randomUUID()}@example.com`);
	await page.getByLabel("Password").fill(stage.password);
	await page.getByLabel(/workspace/i).fill("New Co");
	await page.getByRole("button", { name: "Create account" }).click();
	await expect(setup).toContainText("0 of 3 done");

	await test.step("a server", async () => {
		await setup.getByRole("link", { name: "Add a server" }).click();
		await page.getByRole("button", { name: "Add server" }).click();
		const dialog = page.getByRole("dialog");
		await dialog.getByLabel("Name").fill("shop-1");
		await dialog.getByRole("button", { name: "Add server" }).click();
		const command = await page.getByText(/sudo airlock enroll/).innerText();
		await bare.airlock(...command.trim().split(" ").slice(2));
		bare.set({ folders: [stage.site] });
		await bare.start();
		await expect(page.getByText("Online").first()).toBeVisible({ timeout: 30_000 });
		await goHome();
		await expect(setup).toContainText("1 of 3 done");
	});

	const path = join(stage.site, `${randomUUID()}.conf`);
	writeFileSync(path, "retries = 1\n");
	const agent = await test.step("an agent, whose first question finishes the step", async () => {
		await setup.getByRole("link", { name: "Add an agent" }).click();
		await page.getByRole("button", { name: "Add an agent" }).click();
		await page.getByRole("dialog").getByLabel("Name").fill("Claude Code");
		await page.getByRole("button", { name: "Make a token" }).click();
		const token = await page
			.getByText(/^alk_\S+$/)
			.first()
			.innerText();
		await goHome();
		await expect(setup).toContainText("1 of 3 done");
		const agent = await connectAgent(stage.url, token.trim());
		const read = await agent.call("file_read", { server: "shop-1", path });
		expect(read.text).toContain("retries = 1");
		await expect(setup).toContainText("2 of 3 done");
		return agent;
	});

	const operationId = await ask(agent, "file_write", {
		server: "shop-1",
		path,
		content: "retries = 3\n",
	});
	// It arrives while Home is open, and the menu counts it.
	const waiting = page.getByRole("region", { name: "Waiting for you" });
	await expect(waiting).toContainText("1 waiting for approval");

	await test.step("a device", async () => {
		await setup.getByRole("link", { name: "Pair a device" }).click();
		await page.getByRole("button", { name: "Pair this browser" }).click();
		const command = await page
			.getByText(/devices accept/)
			.first()
			.innerText();
		const args = command
			.trim()
			.split(" ")
			.slice(2)
			.map((word) => word.replace(/^['"]|['"]$/g, ""));
		await bare.airlock(...args, "--yes");
	});

	await goHome();
	await waiting.locator(`a[href$="/approvals/${operationId}"]`).click();
	await approve(page, /\.conf/);
	const after = await agent.call("file_read", { server: "shop-1", path });
	expect(after.text).toContain("retries = 3");
	await goHome();
	await expect(page.getByRole("region", { name: "Last changes" })).toContainText("Approved by");
	await expect(setup).toHaveCount(0);
	await agent.close();
	await context.close();
});
